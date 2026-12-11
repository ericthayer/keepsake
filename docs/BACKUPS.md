# Nightly backups

Keepsake copies its locker data to Netlify Blobs once a day. These backups sit alongside the database snapshots Netlify takes when it publishes a deploy. They give us 30 days of daily restore points, and any single locker can be restored from one.

## How backups run

- **Function:** `netlify/functions/backup.mts` is a [scheduled function](https://docs.netlify.com/build/functions/scheduled-functions/) with `schedule: "0 9 * * *"`, so it runs daily at 09:00 UTC. Scheduled functions run on their schedule only on the **published production deploy**. They have a 30-second limit.
- **Logic:** `lib/server/backup.ts` builds the snapshot, names the key and chooses which keys to prune. The tests are in `tests/backup.test.ts`.
- **What is saved:** a single read-only, repeatable-read transaction reads:
  - `lockers`: every row (`ownerId`, `stateJson`, `version`, `updatedAt`). `stateJson` is the raw saved locker, or `null` for a locker that was never saved.
  - `locker_members`: every row.
  - `locker_invites`: only open invites, meaning not accepted, not revoked and not expired. Each one keeps `id`, `lockerId`, `email`, `role`, `invitedBy`, `createdAt` and `expiresAt`.
- **What is never saved:** `agent_api_keys`, `agent_proposals` and invite `token_hash`. The columns are listed explicitly in the query, so a new column is not backed up until someone adds it on purpose.
- **Where it goes:** a site-wide [Blobs](https://docs.netlify.com/build/data-and-storage/netlify-blobs/) store.

  | Deploy context | Store |
  |---|---|
  | production | `keepsake-backups` |
  | Deploy Preview | `keepsake-backups-deploy-preview` |
  | branch deploy | `keepsake-backups-branch-deploy` |

  Site-wide stores are shared by every deploy. Without separate store names, a manual run on a preview would overwrite, or prune, production backups using data from the preview database.
- **Key and format:** one object per UTC day, named `backups/YYYY-MM-DD.json`. Running again on the same day overwrites that day's object. Its shape is:

  ```json
  { "format": "keepsake-db-backup", "version": 1, "createdAt": "…", "counts": { "lockers": 0, "lockerMembers": 0, "lockerInvites": 0 }, "lockers": [], "lockerMembers": [], "lockerInvites": [] }
  ```

- **Retention:** after a successful write, the function deletes `backups/YYYY-MM-DD.json` keys older than the last 30 UTC days, today included. It never deletes other keys or future-dated keys. If the write fails, nothing is deleted.
- **Logs:** one `backup.completed` line with counts, the number of backups kept and pruned, and durations in milliseconds. A failure logs `backup.failed` with only the error class. Logs never include locker contents, user or locker ids, emails or keys.

## Watch it

In the Netlify UI, open **Logs & metrics → Functions** and choose `backup` to see the next run and the logs. A healthy run logs `backup.completed`, and `counts.lockers` matches the number of lockers you expect. Run it on demand with **Run now** on the same page. It works on a Deploy Preview too, and there it writes to the preview store.

## List and download a backup

Backups contain every locker's records and contacts, plus invitee emails. Treat a downloaded file like the database: keep it on an encrypted disk, never commit it, and delete it when you are done.

**UI:** go to [Data & Storage → Blobs](https://app.netlify.com/projects/keep5ake/blobs), choose `keepsake-backups`, open `backups/` and click **Download** on a day.

**CLI** ([reference](https://cli.netlify.com/commands/blobs/)). Run these from a checkout linked to `keep5ake` (`netlify link`):

```sh
netlify blobs:list keepsake-backups --prefix backups/
netlify blobs:get keepsake-backups backups/2026-12-11.json --output ./keepsake-2026-12-11.json
```

Check the file before using it:

```sh
jq '{format, version, createdAt, counts}' keepsake-2026-12-11.json
```

## Restore one locker into a preview database

Restore through the app's own import flow, not with SQL. The app checks the schema, writes through the normal authorized save path, and accepts imports only into an empty locker, so nothing gets overwritten. Deploy Preview databases are separate branches of production ([deployment notes](NETLIFY_DEPLOYMENT.md)). Restoring into a preview never touches production.

1. Get the locker id. A locker's id is its owner's Netlify Identity user id. Look it up in [Identity](https://app.netlify.com/projects/keep5ake/identity) under that user's details.
2. Extract the locker as a Keepsake version 1 import file:

   ```sh
   LOCKER_ID='paste-the-owner-user-id'
   jq --arg id "$LOCKER_ID" '.lockers[] | select(.ownerId == $id) | {format: "keepsake-backup", schemaVersion: 1, locker: (.stateJson | fromjson)}' keepsake-2026-12-11.json > locker-restore.json
   ```

   If the output is empty, that id is not in the backup. If jq fails on `fromjson` with `null`, the locker was never saved and there is nothing to restore.
3. Open a Deploy Preview and sign in as a test account whose locker is **empty**. The app refuses imports into a locker that already has saved data.
4. In the app, choose import and pick `locker-restore.json`. The app should say "Your backup has been restored."
5. Compare the records, contacts and family note with what you expect.
6. Look up members and open invites for reference only, then re-invite people from the app if needed. Invite links can't be restored, because token hashes are never backed up.

   ```sh
   jq --arg id "$LOCKER_ID" '{members: [.lockerMembers[] | select(.lockerId == $id) | {userId, role}], invites: [.lockerInvites[] | select(.lockerId == $id) | {email, role, expiresAt}]}' keepsake-2026-12-11.json
   ```

7. Delete `keepsake-*.json` and `locker-restore.json` from your machine.

To restore a real user's locker in production, follow the same steps signed in as that user with an empty locker. Only do this with the owner's agreement, and never by writing to the production database directly.

## Restore drill checklist

Do this once before launch on a Deploy Preview, then once a quarter. Record the date and result in `docs/LAUNCH_READINESS.md`.

- [ ] On a Deploy Preview, save a locker for a test account with at least one record, one contact and a family note. Invite a test member.
- [ ] On the Functions page, open `backup` for that deploy and click **Run now**. The log shows `backup.completed` with non-zero `counts.lockers`, and no ids, emails or contents.
- [ ] `netlify blobs:list keepsake-backups-deploy-preview --prefix backups/` shows today's key. `keepsake-backups` has no new key from this run.
- [ ] Download the blob. `jq '.counts'` matches the preview data. `grep -c token_hash` returns 0. The file contains no agent key names or hashes.
- [ ] Follow "Restore one locker" to import the test locker into a second, empty test account on the preview. Records, contacts and note match.
- [ ] After the first production run at 09:00 UTC, `keepsake-backups` has a key for that day and the log counts look right.
- [ ] After 31 days, confirm that the oldest key was pruned and that exactly 30 `backups/` keys remain.
- [ ] Delete the downloaded files and remove the preview test accounts.
