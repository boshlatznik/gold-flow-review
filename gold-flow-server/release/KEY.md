# The release key of GOLD FLOW Server: create it, rotate it, and what to do if it leaks

There is no code-signing certificate (the owner 1.12, spec §8). **The Ed25519 release key is the only thing that makes an update trusted.**
A server runs a release of the Node core only when its `manifest.json` is signed by this key and every file matches the manifest.
The site records a release only after the same check, and `server-release.yml` publishes nothing without it.

- The **private** key exists in one place only: the GitHub environment **`server-release`**, as the secret `GF_RELEASE_PRIVATE_KEY`,
  usable only from `main` (the environment's deployment branch rule). It is never on the site, on a server, in a log, in chat or in git.
- The **public** key is in `release/release-key.pub`, embedded in `GoldFlowServer.exe`, and copied in
  `src/lib/mes/rules/gold-server-release.ts` (`RELEASE_PUBLIC_KEY`). A test keeps the three equal.
- **Only the owner creates the key, on his own computer. It is never generated in CI or by an agent.** Until he does, the file says `none`
  and every release is refused everywhere: nothing is signed, nothing is published, no server takes anything.

## Creating the key (the owner, once; about 5 minutes)

On your own computer, with Node 22 or later. In a folder that is not synced to any cloud:

```
node -e "const c=require('crypto');const k=c.generateKeyPairSync('ed25519');require('fs').writeFileSync('gf-release-private.pem',k.privateKey.export({type:'pkcs8',format:'pem'}));console.log(k.publicKey.export({type:'spki',format:'der'}).subarray(12).toString('base64'))"
```

It prints one line: the **public** key (44 characters, ending in `=`). The file `gf-release-private.pem` is the **private** key.

1. GitHub → the repository → Settings → Environments → **New environment** `server-release`.
   - Deployment branches and tags: **Selected branches** → add `main`. Nothing else.
   - Environment secrets → **Add secret** `GF_RELEASE_PRIVATE_KEY`: paste the whole content of `gf-release-private.pem`
     (from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----`).
   - Add the secret `BLOB_READ_WRITE_TOKEN` there too (the same Vercel Blob token the backup uses).
2. Keep `gf-release-private.pem` offline (a USB stick in a drawer, or a password manager), then delete it from the computer. GitHub
   never shows a secret again; this copy is for rotation only.
3. Send the **public** line (never the private file) to the CTO. A PR puts it in `release/release-key.pub` and in
   `RELEASE_PUBLIC_KEY`. That PR is an agent change: it needs your yes quoted in it and the label `agent-approved`.

From the merge of that PR on, a merged and approved change to `gold-flow-server/` is released by itself (the owner 1.12, "אם הוא בדוק
העדכון יעודכן"), after the build, the tests and the install test pass.

## Rotating the key (yearly, or when someone who had access leaves)

1. the owner creates a new pair as above, but does not replace the secret yet.
2. A PR adds the new public key as a second line in `release/release-key.pub` (the host and the site trust both) and raises the
   version. Released, signed with the **old** key: every server now trusts both.
3. After every server runs that release (the servers screen shows the versions), the owner replaces `GF_RELEASE_PRIVATE_KEY` with the new
   private key, and a PR removes the old public line. Released with the new key.

## If the private key leaks

Act the same day:

1. the owner creates a new pair. **Do not** delete the old secret yet.
2. A **critical** release (`"urgency": "critical", "urgencyReason": "security"` in `version.json`) carries only the new public key in
   `release-key.pub` (the old line removed), signed with the **old** key: it is the last thing the old key ever signs. Critical goes to
   every server at once.
3. Replace `GF_RELEASE_PRIVATE_KEY` with the new private key. From now on only the new key signs, and servers that took step 2 refuse
   anything signed with the old one.
4. Servers that were offline during step 2 take it when they come back (it is still signed by a key they trust). Check the servers
   screen until every server shows the new version.

What a leaked key cannot do: reach a server that does not ask (servers only download what `hello` offers from the site), or run on a
server anything outside a manifest's file list. What it can do: sign a release that servers would accept. That is why step 2 is
critical and the same day.
