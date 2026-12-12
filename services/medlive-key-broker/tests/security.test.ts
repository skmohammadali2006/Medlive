import { describe, expect, it } from "vitest";
import {
  aesGcmAad,
  encryptionContext,
  resourceProjectForType,
  validateBase64,
  validateScope,
  validateStoragePath,
} from "../src/security.js";

const patientScope = {
  project: "patient",
  resource_type: "patient_health_record",
  resource_id: "11111111-1111-4111-8111-111111111111",
  patient_id: "22222222-2222-4222-8222-222222222222",
  purpose: "Patient opened their Health Vault record",
};

describe("Medlive key broker request scoping", () => {
  it("maps supported resource types to their owning project", () => {
    expect(resourceProjectForType("patient_health_record")).toBe("patient");
    expect(resourceProjectForType("clinical_note")).toBe("doctor");
    expect(resourceProjectForType("unknown")).toBeNull();
  });

  it("rejects a patient resource presented as a Doctor database resource", () => {
    expect(() => validateScope({ ...patientScope, project: "doctor" })).toThrow();
  });

  it("requires a consultation identifier for Doctor records", () => {
    expect(() => validateScope({
      ...patientScope,
      project: "doctor",
      resource_type: "clinical_note",
    })).toThrow();
  });

  it("binds encryption context to project, patient and consultation", () => {
    const scope = validateScope({
      ...patientScope,
      consultation_id: null,
    });
    expect(encryptionContext(scope)).toEqual({
      medlive_project: "patient",
      resource_type: "patient_health_record",
      resource_id: patientScope.resource_id,
      patient_id: patientScope.patient_id,
      consultation_id: "none",
    });
  });

  it("creates resource-specific AES-GCM additional authenticated data", () => {
    const first = validateScope(patientScope);
    const second = validateScope({
      ...patientScope,
      resource_id: "33333333-3333-4333-8333-333333333333",
    });
    expect(Buffer.from(aesGcmAad(first)).toString()).not.toBe(Buffer.from(aesGcmAad(second)).toString());
  });

  it("accepts only canonical base64 within the requested bounds", () => {
    expect(validateBase64(Buffer.from(new Uint8Array(12)).toString("base64"), 12, 12)).toHaveLength(12);
    expect(() => validateBase64("not base64!", 1, 50)).toThrow();
  });

  it("restricts a file path to its patient namespace", () => {
    const scope = validateScope(patientScope);
    expect(() => validateStoragePath(scope, "patients/other/records/a/report.pdf")).toThrow();
    expect(() => validateStoragePath(scope, "patients/22222222-2222-4222-8222-222222222222/records/a/report.pdf")).not.toThrow();
  });
});
