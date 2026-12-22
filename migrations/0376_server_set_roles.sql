-- 0376: the owner switches a plant server's roles from the servers page (the owner 15.12.2026, "כן, לבנות מהאתר").
--   • the server command list gains set-roles (a closed list; args rebuilt on the site from on / off / ciToken only,
--     ciToken removed from the row when the command is done or cancelled). Additive: the list only grows.
alter table server_commands drop constraint if exists server_commands_verb_check;
alter table server_commands add constraint server_commands_verb_check
  check (verb in ('pin', 'rollback', 'selftest', 'send-logs', 'rediscover', 'rotate-key', 'cutover', 'erp-read', 'set-roles'));
