import { DownloadIcon } from "lucide-react";

import { SettingsCard } from "@/components/settings/settings-frame";
import { readBackupSettings } from "@/lib/backup";

// Tenant-scoped organisation data export plus server-level automatic backup
// status. Automatic backups are a server configuration (a separate private Blob
// store), never a setting a browser can change, so that card only reports.

export function BackupsPanel() {
  const backup = readBackupSettings();

  return (
    <>
      <SettingsCard
        description="Download a JSON bundle of this organisation's settings, members, teams, envelopes, agreements, templates, builder documents, invitations, webhooks and audit trail."
        id="organization-export"
        title="Organisation data export"
      >
        <p className="text-sm leading-6 text-(--secondary)">
          The export contains only records belonging to your active organisation
          and never includes credentials, tokens or another organisation&apos;s
          data.
        </p>
        <div>
          <a
            className="btn-quiet inline-flex w-fit items-center gap-2"
            download="pactora-organization-export.json"
            href="/api/organizations/export"
          >
            <DownloadIcon aria-hidden="true" className="size-4" />
            Download organisation export (.json)
          </a>
        </div>
      </SettingsCard>

      <SettingsCard
        description="A daily copy of the database and every stored document, kept in a separate private store."
        id="backups"
        title="Backups"
      >
        {backup ? (
          <div className="notice notice-success" role="status">
            Automatic backups are on. Each backup is kept for {backup.keepDays}{" "}
            days.
          </div>
        ) : (
          <div className="notice notice-warning" role="status">
            Automatic backups are off. A server administrator turns them on by
            setting{" "}
            <code className="text-xs">BACKUP_BLOB_READ_WRITE_TOKEN</code> to a
            separate private Blob store. Self-hosted installs can also back up
            PostgreSQL and the storage folder with their own tools.
          </div>
        )}
        <p className="text-sm leading-6 text-(--secondary)">
          To restore, run <code className="text-xs">npm run restore-backup</code>{" "}
          on a server with the database credentials. The signing keys and{" "}
          <code className="text-xs">BETTER_AUTH_SECRET</code> must be the same
          as when the backup was made, so keep them with your backups. See
          docs/backup-and-restore.md.
        </p>
      </SettingsCard>
    </>
  );
}
