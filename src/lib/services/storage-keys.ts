import path from "node:path";

const ORG_ROOT_SEGMENT = "orgs";
const STORAGE_ROOT_SEGMENT = "users";
const ENVELOPE_ROOT_SEGMENT = "envelopes";
const TEMPLATE_ROOT_SEGMENT = "templates";
const CERTIFICATE_ROOT_SEGMENT = "certificates";
const INTERNAL_CERTIFICATE_FILE_NAME = "internal.pdf";
const RECIPIENT_CERTIFICATE_FILE_NAME = "recipient.pdf";
const LEGACY_INTERNAL_EVIDENCE_FILE_NAME = "internal.json";
const LEGACY_RECIPIENT_EVIDENCE_FILE_NAME = "recipient.json";

const PENDING_UPLOAD_ROOT_SEGMENT = "uploads";
const PENDING_UPLOAD_NAME_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/;

export type CertificateAudience = "internal" | "recipient";

type EnvelopeStorageIdentity = {
  envelopeId: string;
  organizationId?: string;
  userId: string;
};

/**
 * Where a user's browser may put a PDF before the app has looked at it.
 * Ends with a slash; the browser adds "<uuid>.pdf". Scoped by organizationId
 * when provided so tenant uploads are strictly partitioned in object storage.
 */
export function buildPendingUploadPrefix(
  userId: string,
  organizationId?: string,
): string {
  if (organizationId) {
    return `${ORG_ROOT_SEGMENT}/${organizationId}/${PENDING_UPLOAD_ROOT_SEGMENT}/${userId}/`;
  }

  return `${PENDING_UPLOAD_ROOT_SEGMENT}/${userId}/`;
}

/** True only for a pending upload key that belongs to this user (and org when scoped). */
export function isPendingUploadKey(
  key: string,
  userId: string,
  organizationId?: string,
): boolean {
  if (userId.length === 0 || userId.includes("/")) {
    return false;
  }

  if (organizationId !== undefined) {
    if (organizationId.length === 0 || organizationId.includes("/")) {
      return false;
    }
    const orgPrefix = buildPendingUploadPrefix(userId, organizationId);
    if (
      key.startsWith(orgPrefix) &&
      PENDING_UPLOAD_NAME_PATTERN.test(key.slice(orgPrefix.length))
    ) {
      return true;
    }
    return false;
  }

  const prefix = buildPendingUploadPrefix(userId);

  return (
    key.startsWith(prefix) &&
    PENDING_UPLOAD_NAME_PATTERN.test(key.slice(prefix.length))
  );
}

export function buildEnvelopePrefix(input: EnvelopeStorageIdentity): string {
  if (input.organizationId) {
    return path.posix.join(
      ORG_ROOT_SEGMENT,
      input.organizationId,
      STORAGE_ROOT_SEGMENT,
      input.userId,
      ENVELOPE_ROOT_SEGMENT,
      input.envelopeId,
    );
  }

  return path.posix.join(
    STORAGE_ROOT_SEGMENT,
    input.userId,
    ENVELOPE_ROOT_SEGMENT,
    input.envelopeId,
  );
}

export function buildEnvelopeOriginalPdfKey(
  input: EnvelopeStorageIdentity,
): string {
  return path.posix.join(buildEnvelopePrefix(input), "original.pdf");
}

/**
 * The picture of the first page shown on the dashboard. It sits beside the
 * original so that whatever removes an envelope's files can find it without
 * a database column: it may or may not exist.
 *
 * The folder comes from where the original is stored, not from who owns the
 * envelope now. An envelope handed to another account keeps its files where
 * they were, and its picture has to be found, and removed, there too. An
 * original that is not in a folder named after its envelope shares that
 * folder with other files, so its picture goes under the owner instead.
 */
export function buildEnvelopeThumbnailKey(
  input: EnvelopeStorageIdentity & {
    sourcePdfKey: string;
  },
): string {
  const sourceFolder = path.posix.dirname(
    input.sourcePdfKey.trim().replaceAll("\\", "/"),
  );
  const folder =
    path.posix.basename(sourceFolder) === input.envelopeId
      ? sourceFolder
      : buildEnvelopePrefix(input);

  return path.posix.join(folder, "thumbnail.jpg");
}

/**
 * One signer's revision of the PDF, when signers sign with their own
 * certificates through a signing provider: prepared, then signed. It sits
 * beside the original, for the same reason as the thumbnail.
 */
export function buildSignerRevisionKey(
  input: EnvelopeStorageIdentity & {
    sessionId: string;
    sourcePdfKey: string;
  },
): string {
  return path.posix.join(
    path.posix.dirname(buildEnvelopeThumbnailKey(input)),
    "revisions",
    `${input.sessionId}.pdf`,
  );
}

/**
 * A template's own copy of its document. It is a copy, not the file of the
 * envelope it was made from, so neither can take the other's file with it
 * when it is deleted.
 */
export function buildTemplatePdfKey(input: {
  organizationId?: string;
  templateId: string;
  userId: string;
}): string {
  if (input.organizationId) {
    return path.posix.join(
      ORG_ROOT_SEGMENT,
      input.organizationId,
      STORAGE_ROOT_SEGMENT,
      input.userId,
      TEMPLATE_ROOT_SEGMENT,
      input.templateId,
      "original.pdf",
    );
  }

  return path.posix.join(
    STORAGE_ROOT_SEGMENT,
    input.userId,
    TEMPLATE_ROOT_SEGMENT,
    input.templateId,
    "original.pdf",
  );
}

export function buildEnvelopeSignedPdfKey(
  input: EnvelopeStorageIdentity,
): string {
  return path.posix.join(buildEnvelopePrefix(input), "final.pdf");
}

export function buildEnvelopeCertificateKey(
  input: EnvelopeStorageIdentity & {
    audience: CertificateAudience;
  },
): string {
  const fileName =
    input.audience === "internal"
      ? INTERNAL_CERTIFICATE_FILE_NAME
      : RECIPIENT_CERTIFICATE_FILE_NAME;

  return path.posix.join(
    buildEnvelopePrefix(input),
    CERTIFICATE_ROOT_SEGMENT,
    fileName,
  );
}

/**
 * A drawn signature, under a key of its own for each submission: of two
 * submissions by the same signer at once, the one that fails then deletes
 * only its own pictures, never the ones the other saved.
 */
export function buildSignatureImageKey(
  input: EnvelopeStorageIdentity & {
    fieldId: string;
    submissionId: string;
  },
): string {
  return path.posix.join(
    buildEnvelopePrefix(input),
    "signatures",
    `${input.fieldId}-${input.submissionId}.png`,
  );
}

export function getRecipientCertificateKey(evidenceKey: string): string {
  const normalizedKey = evidenceKey.trim().replaceAll("\\", "/");

  if (normalizedKey.endsWith(`/${INTERNAL_CERTIFICATE_FILE_NAME}`)) {
    return `${normalizedKey.slice(0, -INTERNAL_CERTIFICATE_FILE_NAME.length)}${RECIPIENT_CERTIFICATE_FILE_NAME}`;
  }

  if (normalizedKey.endsWith(`/${LEGACY_INTERNAL_EVIDENCE_FILE_NAME}`)) {
    return `${normalizedKey.slice(0, -LEGACY_INTERNAL_EVIDENCE_FILE_NAME.length)}${LEGACY_RECIPIENT_EVIDENCE_FILE_NAME}`;
  }

  throw new Error(
    `Cannot derive recipient certificate key from "${normalizedKey}".`,
  );
}
