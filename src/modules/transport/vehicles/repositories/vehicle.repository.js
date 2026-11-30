import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { and, asc, eq } from "drizzle-orm";
import { createRepository } from "../../../../common/database/repository.js";
import { decryptField, encryptField } from "../../../../common/crypto/fieldEncryption.js";
import { sealedRepository } from "../../../../common/crypto/sealedRepository.js";
import { transportVehicles as vehicles } from "../models/vehicle.schema.js";

/* The driver's licence number (an identity document) is encrypted at rest (AUD-065) */
const seal = values =>
  values?.driverLicenseNumber === undefined
    ? values
    : { ...values, driverLicenseNumber: values.driverLicenseNumber && encryptField(values.driverLicenseNumber) };
const open = row =>
  row && "driverLicenseNumber" in row ? { ...row, driverLicenseNumber: decryptField(row.driverLicenseNumber) } : row;

export const vehicleRepository = {
  ...sealedRepository(
    createRepository({ table: vehicles, queryKey: "transportVehicles", orderBy: asc(vehicles.registrationNumber) }),
    { seal, open }
  ),

  /* Lock a vehicle for the rest of the transaction (capacity and status changes) */
  lockForUpdate: async (tenantId, vehicleId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(vehicles)
      .where(and(eq(vehicles.tenantId, tenantId), eq(vehicles.id, vehicleId), eq(vehicles.isActive, true)))
      .for("update");
    return open(row ?? null);
  }
};

describeDuplicates({
  transport_vehicles_tenant_registration_uq: ({ registrationNumber }) =>
    `A vehicle with registration number ${registrationNumber} already exists`
});
