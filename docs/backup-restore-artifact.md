# Database backup artifact restore

The scheduled backup workflow uploads only an OpenPGP-encrypted PostgreSQL custom archive. The GitHub artifact is not a plaintext database export.

## Decrypt

The workflow uses `BACKUP_ENCRYPTION_KEY` when that GitHub Actions secret is configured. Otherwise, it derives the passphrase from the exact `SUPABASE_DB_URL` secret value used by the successful backup run:

```python
import hashlib

material = "the exact SUPABASE_DB_URL value used by the backup"
passphrase = hashlib.sha256(
    b"sherlock-scholes-postgres-backup-v1\\0" + material.encode()
).hexdigest()
print(passphrase)
```

Keep the connection URI private. Do not paste it into logs or command-line arguments. Store the derived passphrase in a protected secret manager before rotating the database password.

Decrypt and inspect the archive:

```sh
gpg --batch --yes --pinentry-mode loopback \
  --passphrase-file /secure/path/backup-passphrase \
  --decrypt --output database.dump database.dump.gpg
pg_restore --list database.dump
```

## Restore

Restore into an empty or intentionally selected PostgreSQL database after verifying the target:

```sh
pg_restore --no-owner --dbname "$RESTORE_DATABASE_URL" database.dump
```

Do not use `--clean` against production unless the destructive replacement has been separately planned and approved. The artifact includes only the encrypted database archive, its SHA-256 checksum, and the `pg_dump` version. Retention is seven days.


## Scope and limitations

This workflow backs up PostgreSQL only. It includes database schemas, rows, functions, and metadata captured by `pg_dump`, including Supabase database metadata. It does **not** export the binary objects stored in Supabase Storage buckets; those require a separate object-by-object export and checksum verification before the project can be considered fully backed up.

The GitHub artifact retention is seven days. Download and move a verified artifact to durable storage before it expires. A successful `pg_restore --list` checks the archive catalog; it is not a full restore test. A migration is not complete until the dump has been restored into a separate compatible Supabase/PostgreSQL target and application-level reads have been verified.
