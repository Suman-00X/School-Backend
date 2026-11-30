import { diaryService } from "../../../academics/diary/index.js";
import { studentAccess } from "../../shared/services/studentAccess.service.js";

export const portalDiaryService = {
  /* Reads: the year in X-Academic-Year-Id (one the student was enrolled in); signing: the current year */
  days: async (ctx, studentId, range) => {
    await studentAccess.assertYear(ctx, studentId);
    return diaryService.daysForStudent(ctx, studentId, range);
  },

  day: async (ctx, studentId, date) => {
    await studentAccess.assertYear(ctx, studentId);
    return diaryService.dayForStudent(ctx, studentId, date);
  },

  sign: async (ctx, studentId, body) => {
    await studentAccess.assertCurrentYear(ctx, studentId);
    return diaryService.sign(ctx, studentId, body);
  }
};
