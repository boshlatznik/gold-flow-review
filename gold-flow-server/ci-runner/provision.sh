#!/bin/bash
# GOLD FLOW Server, role "ci" (the owner 14.12.2026): sets up the GitHub Actions runner inside the WSL2 distro GoldFlowCI. Run once by
# install.ps1, as root inside the distro, under the Windows account gf-ci. The registration token comes on stdin and is never written.
#   provision.sh --repo URL --name NAME --labels L --count N --runner-url U --runner-sha256 S
# What it leaves:
#   • user "runner" with no sudo and no password; N runners under /home/runner/r1..rN, each registered with the labels, started by
#     /usr/local/sbin/gf-ci-run (the Windows task runs that, nothing else);
#   • /etc/wsl.conf: no Windows drives (automount off), no Windows programs (interop off), the network rule at every boot;
#   • /usr/local/sbin/gf-ci-net: the plant's network is closed (private, link-local and CGNAT ranges, IPv4 and IPv6) except DNS to the
#     WSL gateway, so a job reaches the Internet only: never Hashavshevet, a printer, a share or the host's own ports;
#   • a job-started hook that empties the work folder but the tool cache, so every job starts clean.
set -euo pipefail

REPO="" NAME="" LABELS="" COUNT=2 RUNNER_URL="" RUNNER_SHA=""
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --labels) LABELS="$2"; shift 2 ;;
    --count) COUNT="$2"; shift 2 ;;
    --runner-url) RUNNER_URL="$2"; shift 2 ;;
    --runner-sha256) RUNNER_SHA="$2"; shift 2 ;;
    *) echo "provision: unknown argument $1" >&2; exit 2 ;;
  esac
done
[[ "$REPO" =~ ^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "provision: --repo must be https://github.com/owner/repo" >&2; exit 2; }
[[ "$NAME" =~ ^[A-Za-z0-9_.-]{1,40}$ ]] || { echo "provision: bad --name" >&2; exit 2; }
[[ "$LABELS" =~ ^[a-z0-9-]+(,[a-z0-9-]+)*$ ]] || { echo "provision: bad --labels" >&2; exit 2; }
[[ "$COUNT" =~ ^[1-4]$ ]] || { echo "provision: --count is 1 to 4" >&2; exit 2; }
[[ "$RUNNER_URL" =~ ^https://github\.com/actions/runner/releases/download/ ]] || { echo "provision: bad --runner-url" >&2; exit 2; }
[[ "$RUNNER_SHA" =~ ^[0-9a-f]{64}$ ]] || { echo "provision: bad --runner-sha256" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "provision: run as root" >&2; exit 2; }
IFS= read -r TOKEN || true
[[ "$TOKEN" =~ ^[A-Za-z0-9]{20,100}$ ]] || { echo "provision: no registration token on stdin" >&2; exit 2; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# what the routed jobs use (scripts/ci-runner-routing.mjs): git and curl for checkout and setup-node, the rest for the runner itself.
# Nothing a job could use to become root: no sudo for the runner user
apt-get install -y -qq --no-install-recommends ca-certificates curl git jq unzip xz-utils tar gzip iptables libicu74 libssl3 tzdata gh gnupg >/dev/null
# stage 2 (the nightly backup on this runner): the PostgreSQL 18 client from PostgreSQL's own repository, the same as on GitHub's machines,
# so backup.yml's pg_dump / pg_restore / psql (/usr/lib/postgresql/18/bin) are here without sudo in the job
install -d /usr/share/postgresql-common/pgdg
curl -fsSo /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main" > /etc/apt/sources.list.d/pgdg.list
apt-get update -qq
apt-get install -y -qq --no-install-recommends postgresql-client-18 >/dev/null

id runner >/dev/null 2>&1 || useradd --create-home --shell /bin/bash runner
passwd -l runner >/dev/null
rm -f /etc/sudoers.d/runner
if getent group sudo | grep -qw runner; then gpasswd -d runner sudo >/dev/null; fi

# the network: Internet only (see the header)
cat > /usr/local/sbin/gf-ci-net <<'NET'
#!/bin/bash
# GOLD FLOW Server CI runner: close the plant's network to every job (Internet only). Runs at every boot of the distro (wsl.conf).
set -u
gw=$(awk '/^nameserver/ {print $2; exit}' /etc/resolv.conf)
for t in iptables ip6tables; do $t -F OUTPUT 2>/dev/null || true; done
iptables -A OUTPUT -o lo -j ACCEPT
if [ -n "$gw" ]; then
  iptables -A OUTPUT -d "$gw" -p udp --dport 53 -j ACCEPT
  iptables -A OUTPUT -d "$gw" -p tcp --dport 53 -j ACCEPT
fi
for net in 10.20.30.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do
  iptables -A OUTPUT -d "$net" -j REJECT
done
ip6tables -A OUTPUT -o lo -j ACCEPT
for net in fc00::/7 fe80::/10; do
  ip6tables -A OUTPUT -d "$net" -j REJECT
done
NET
chmod 755 /usr/local/sbin/gf-ci-net

# the job-started hook: an empty work folder but the tool cache (Node) and the actions' cache
cat > /usr/local/sbin/gf-ci-job-started <<'HOOK'
#!/bin/bash
set -u
work="${RUNNER_WORKSPACE:-}"
[ -n "$work" ] || exit 0
root=$(dirname "$work")
case "$root" in /home/runner/r[0-9]/_work) ;; *) exit 0 ;; esac
find "$root" -mindepth 1 -maxdepth 1 ! -name _tool ! -name _actions ! -name "$(basename "$work")" -exec rm -rf {} + 2>/dev/null || true
exit 0
HOOK
chmod 755 /usr/local/sbin/gf-ci-job-started

# the runner itself, checked against its pinned sha256 (versions.json)
tmp=$(mktemp -d)
curl -fsSL --retry 4 -o "$tmp/runner.tar.gz" "$RUNNER_URL"
echo "$RUNNER_SHA  $tmp/runner.tar.gz" | sha256sum -c --quiet -
for i in $(seq 1 "$COUNT"); do
  dir="/home/runner/r$i"
  if [ -f "$dir/.runner" ]; then
    # registered before (a re-run of the setup): taken off and registered again with the new token
    su runner -c "cd '$dir' && ./config.sh remove --token '$TOKEN'" >/dev/null 2>&1 || true
  fi
  rm -rf "$dir"
  mkdir -p "$dir"
  tar -xzf "$tmp/runner.tar.gz" -C "$dir"
  printf 'ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/sbin/gf-ci-job-started\nTZ=Asia/Jerusalem\n' > "$dir/.env"
  chown -R runner:runner "$dir"
  "$dir/bin/installdependencies.sh" >/dev/null 2>&1 || true
  su runner -c "cd '$dir' && ./config.sh --unattended --replace --url '$REPO' --token '$TOKEN' --name '$NAME-$i' --labels '$LABELS' --work _work" >/dev/null
done
rm -rf "$tmp"
unset TOKEN

# what the Windows task starts: every runner, and the distro stays up while any of them runs
cat > /usr/local/sbin/gf-ci-run <<RUN
#!/bin/bash
set -u
/usr/local/sbin/gf-ci-net
pids=()
for i in \$(seq 1 $COUNT); do
  su runner -c "cd /home/runner/r\$i && exec ./run.sh" &
  pids+=(\$!)
done
# the heartbeat GOLD FLOW Server reads (CiRunner.cs): one line every 5 minutes with the runners still alive
(
  while sleep 300; do
    alive=0
    for p in "\${pids[@]}"; do kill -0 "\$p" 2>/dev/null && alive=\$((alive + 1)); done
    echo "gf-ci alive \$(date -u +%s) \$alive/$COUNT"
  done
) &
hb=\$!
echo "gf-ci alive \$(date -u +%s) $COUNT/$COUNT"
wait -n "\${pids[@]}"
code=\$?
kill "\${pids[@]}" "\$hb" 2>/dev/null
exit \$code
RUN
chmod 755 /usr/local/sbin/gf-ci-run

cat > /etc/wsl.conf <<'CONF'
# GOLD FLOW Server CI runner (provision.sh): no Windows drives, no Windows programs, Internet only
[automount]
enabled = false
mountFsTab = false
[interop]
enabled = false
appendWindowsPath = false
[boot]
command = /usr/local/sbin/gf-ci-net
[user]
default = runner
CONF

echo "provision: $COUNT runner(s) registered as $NAME-1..$COUNT with labels $LABELS"
