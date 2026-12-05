import { createCrudController } from "../../../../common/crud/crudController.js";
import { created, ok } from "../../../../common/http/responses.js";
import { admissionService } from "../../admissions/index.js";
import { studentService } from "../services/student.service.js";
import { studentFields } from "../services/studentFields.service.js";

const crud = createCrudController(studentService, { singular: "Student", plural: "Students", idParam: "studentId" });

export const studentController = {
  list: crud.list,
  update: crud.update,

  /* A read that shows the sensitive fields is recorded (who read whose; never the values) */
  getById: async (req, res) => {
    const student = await studentService.getById(req.context, req.params.studentId);
    if ((await studentFields.accessOf(req.context)).sensitive) {
      res.locals.auditRead = {
        access: "SENSITIVE_READ",
        entityId: student.id,
        summary: `Student ${student.admissionNumber}`
      };
    }
    return ok(res, student, "Student retrieved successfully");
  },

  admit: async (req, res) =>
    created(res, await admissionService.admit(req.context, req.body), "Student admitted successfully")
};
