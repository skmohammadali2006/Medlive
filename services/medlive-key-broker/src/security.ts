export type ResourceProject = "patient" | "doctor";
export type ActorProject = "patient" | "doctor" | "admin";
export type ActorRole = "patient" | "doctor" | "admin";
export type Operation = "encrypt" | "decrypt";

export interface AccessScope {
  project: ResourceProject;
  resource_type: string;
  resource_id: string;
  patient_id: string;
  consultation_id: string | null;
  purpose: string;
}

export interface Actor {
  project: ActorProject;
  role: ActorRole;
  id: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PATIENT_RESOURCE_TYPES = new Set([
  "patient_health_record",
  "patient_profile",
  "carecore_ai_log",
]);

const DOCTOR_RESOURCE_TYPES = new Set([
  "patient_health_vault_record",
  "clinical_note",
  "prescription",
  "prescription_pdf",
  "consultation_message",
  "transcript_segment",
  "transcript_summary",
]);

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function resourceProjectForType(resourceType: string): ResourceProject | null {
  if (PATIENT_RESOURCE_TYPES.has(resourceType)) return "patient";
  if (DOCTOR_RESOURCE_TYPES.has(resourceType)) return "doctor";
  return null;
}

export function validateScope(input: Record<string, unknown>): AccessScope {
  const project = input.project;
  const resourceType = typeof input.resource_type === "string" ? input.resource_type : "";
  const resourceId = typeof input.resource_id === "string" ? input.resource_id : "";
  const patientId = typeof input.patient_id === "string" ? input.patient_id : "";
  const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
  const purpose = typeof input.purpose === "string" ? input.purpose.trim() : "";

  if (project !== "patient" && project !== "doctor") {
    throw new Error("Unsupported medical data project.");
  }
  if (resourceProjectForType(resourceType) !== project) {
    throw new Error("Resource type does not belong to the requested project.");
  }
  if (!isUuid(resourceId) || !isUuid(patientId)) {
    throw new Error("A valid resource UUID and patient UUID are required.");
  }
  if (project === "doctor" && !isUuid(consultationId)) {
    throw new Error("A valid consultation UUID is required for Doctor records.");
  }
  if (project === "patient" && consultationId && !isUuid(consultationId)) {
    throw new Error("The consultation UUID is invalid.");
  }
  if (purpose.length < 5 || purpose.length > 500) {
    throw new Error("A documented purpose between 5 and 500 characters is required.");
  }
  if (resourceType === "transcript_summary" && consultationId !== resourceId) {
    throw new Error("A transcript summary must use its consultation UUID as the resource UUID.");
  }

  return {
    project,
    resource_type: resourceType,
    resource_id: resourceId,
    patient_id: patientId,
    consultation_id: consultationId || null,
    purpose,
  };
}

export function validateActor(input: Record<string, unknown>): Actor {
  const project = input.actor_project;
  const role = input.actor_role;
  if (
    (project !== "patient" && project !== "doctor" && project !== "admin") ||
    (role !== "patient" && role !== "doctor" && role !== "admin")
  ) {
    throw new Error("The actor project or role is invalid.");
  }
  if (
    (project === "patient" && role !== "patient") ||
    (project === "doctor" && role !== "doctor") ||
    (project === "admin" && role !== "admin")
  ) {
    throw new Error("The actor role does not match its authenticated project.");
  }
  return { project, role, id: "" };
}

export function encryptionContext(scope: AccessScope): Record<string, string> {
  return {
    medlive_project: scope.project,
    resource_type: scope.resource_type,
    resource_id: scope.resource_id,
    patient_id: scope.patient_id,
    consultation_id: scope.consultation_id ?? "none",
  };
}

export function aesGcmAad(scope: AccessScope): Uint8Array {
  return new TextEncoder().encode(
    `medlive:v1:${scope.project}:${scope.resource_type}:${scope.resource_id}`,
  );
}

export function validateBase64(value: string, minBytes: number, maxBytes: number): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error("Invalid base64 value.");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < minBytes || bytes.length > maxBytes || bytes.toString("base64") !== value) {
    throw new Error("The encoded value has an invalid length or format.");
  }
  return new Uint8Array(bytes);
}

export function validateStoragePath(scope: AccessScope, storagePath: string): void {
  if (!storagePath || storagePath.length > 1024 || storagePath.startsWith("/") || storagePath.includes("\\")) {
    throw new Error("The encrypted storage path is invalid.");
  }
  const parts = storagePath.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("The encrypted storage path is invalid.");
  }
  const allowed =
    scope.project === "patient"
      ? storagePath.startsWith(`patients/${scope.patient_id}/records/`)
      : scope.resource_type === "prescription_pdf"
        ? storagePath.startsWith(`prescriptions/${scope.resource_id}/`)
        : scope.resource_type === "patient_health_vault_record"
          ? storagePath.startsWith(`patients/${scope.patient_id}/records/`)
          : scope.resource_type === "consultation_message"
            ? Boolean(scope.consultation_id && storagePath.startsWith(`consultations/${scope.consultation_id}/attachments/`))
            : false;
  if (!allowed) throw new Error("The encrypted object path does not match the authorised resource.");
}
