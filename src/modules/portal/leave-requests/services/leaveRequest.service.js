import { studentLeaveService } from "../../../academics/student-leaves/index.js";
import { studentAccess } from "../../shared/services/studentAccess.service.js";

export const portalLeaveService = {
  /* The year's requests (X-Academic-Year-Id: a year the student was enrolled in) */
  list: async (ctx, studentId, query) => {
    await studentAccess.assertYear(ctx, studentId);
    return studentLeaveService.forStudent(ctx, studentId, query);
  },

  apply: async (ctx, studentId, body) => {
    await studentAccess.assert(ctx, studentId);
    return studentLeaveService.apply(ctx, studentId, body);
  },

  cancel: async (ctx, studentId, requestId, body) => {
    await studentAccess.assert(ctx, studentId);
    return studentLeaveService.cancel(ctx, studentId, requestId, body);
  }
};
