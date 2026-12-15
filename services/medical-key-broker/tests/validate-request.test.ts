import assert from "node:assert/strict";
import { test } from "node:test";

process.env.AWS_REGION ??= "ap-southeast-2";
const { validateRequest, auditActionForFailure } = await import("../src/index.ts");

const doctorId = "11111111-1111-4111-8111-111111111111";
const otherDoctorId = "22222222-2222-4222-8222-222222222222";

test("Admin may validate a Doctor signature decrypt scope for its owner", () => {
  const scope = validateRequest({
    project: "doctor",
    auth_project: "admin",
    resource_type: "doctor_signature",
    resource_id: doctorId,
    patient_id: doctorId,
  });
  assert.equal(scope.project, "doctor");
  assert.equal(scope.authProject, "admin");
  assert.equal(scope.resourceType, "doctor_signature");
  assert.equal(scope.resourceId, doctorId);
  assert.equal(scope.patientId, doctorId);
  assert.equal(scope.consultationId, null);
});

test("Admin signature scope rejects a different Doctor owner", () => {
  assert.throws(() => validateRequest({
    project: "doctor",
    auth_project: "admin",
    resource_type: "doctor_signature",
    resource_id: otherDoctorId,
    patient_id: doctorId,
  }), /owner's profile-only encryption scope/);
});

test("Admin signature scope rejects consultation-scoped access", () => {
  assert.throws(() => validateRequest({
    project: "doctor",
    auth_project: "admin",
    resource_type: "doctor_signature",
    resource_id: doctorId,
    patient_id: doctorId,
    consultation_id: otherDoctorId,
  }), /Doctor-owned resources require a self-owned or separately approved Admin request/);
});

test("Patient authentication cannot use the Admin signature review scope", () => {
  assert.throws(() => validateRequest({
    project: "doctor",
    auth_project: "patient",
    resource_type: "doctor_signature",
    resource_id: doctorId,
    patient_id: doctorId,
  }), /Doctor-owned resources require a self-owned or separately approved Admin request/);
});

test("auditActionForFailure preserves endpoint-specific action on 5xx errors", () => {
  assert.equal(auditActionForFailure("/v1/data-keys/generate", false), "data_key_generate");
  assert.equal(auditActionForFailure("/v1/envelopes/register", false), "envelope_register");
  assert.equal(auditActionForFailure("/v1/data-keys/unwrap", false), "data_key_unwrap");
  assert.equal(auditActionForFailure("/v1/envelopes/register", true), "access_denied");
});
