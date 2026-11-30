import {
  behaviourFollowUpService,
  behaviourRemarkService,
  behaviourTrendsService
} from "../../../academics/behaviour-remarks/index.js";
import { studentAccess } from "../../shared/services/studentAccess.service.js";

/* Families never see staff-only entries, staff notes, or follow-ups not shared with them */
export const portalBehaviourService = {
  /* The year's log (X-Academic-Year-Id: a year the student was enrolled in), each entry with
     the follow-ups shared with the family */
  list: async (ctx, studentId, query) => {
    await studentAccess.assertYear(ctx, studentId);
    const result = await behaviourRemarkService.forStudent(ctx, studentId, query);
    const shared = await behaviourFollowUpService.sharedFor(
      ctx,
      result.rows.map(r => r.id)
    );
    return { ...result, rows: result.rows.map(r => ({ ...r, followUps: shared.get(r.id) ?? [] })) };
  },

  summary: async (ctx, studentId) => {
    await studentAccess.assertYear(ctx, studentId);
    return behaviourRemarkService.summaryForStudent(ctx, studentId);
  },

  /* The child's months, categories and points */
  trends: async (ctx, studentId, query) => {
    await studentAccess.assertYear(ctx, studentId);
    return behaviourTrendsService.forStudent(ctx, studentId, query);
  },

  acknowledge: async (ctx, studentId, remarkId) => {
    await studentAccess.assert(ctx, studentId);
    return behaviourRemarkService.acknowledge(ctx, studentId, remarkId);
  }
};
