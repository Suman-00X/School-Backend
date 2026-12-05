import { createRepository } from "../../../../common/database/repository.js";
import { pastPayments } from "../models/pastPayment.schema.js";

export const pastPaymentRepository = createRepository({ table: pastPayments, queryKey: "pastPayments" });
