import { getTableName, sql } from "drizzle-orm";
import { users } from "../../accounts/models/user.schema.js";
import { students } from "../../students/models/student.schema.js";

/* Name orders for ?sort= on lists whose rows point at an account. They are correlated
   subqueries written with their own table aliases: the relational query builder rewrites every
   column object in an ORDER BY to the listed table, so only the outer column is one. */
const quoted = name => `"${name}"`;
const USERS = quoted(getTableName(users));
const STUDENTS = quoted(getTableName(students));
const nameOf = alias =>
  `lower(concat_ws(' ', ${alias}.${quoted(users.firstName.name)}, ${alias}.${quoted(users.lastName.name)}))`;

/* ?sort=name on a list of profiles (students, parents, staff, teachers): the account's name
   as people read it (first, then last), any case */
export const personNameSort = userIdColumn =>
  sql`(select ${sql.raw(nameOf("sort_user"))} from ${sql.raw(USERS)} sort_user where sort_user.${sql.raw(quoted(users.id.name))} = ${userIdColumn})`;

/* ?sort=student on a list of records about a student (invoices, payments): the student's name */
export const studentNameSort = studentIdColumn =>
  sql`(select ${sql.raw(nameOf("sort_user"))} from ${sql.raw(STUDENTS)} sort_student join ${sql.raw(USERS)} sort_user on sort_user.${sql.raw(quoted(users.id.name))} = sort_student.${sql.raw(quoted(students.userId.name))} where sort_student.${sql.raw(quoted(students.id.name))} = ${studentIdColumn})`;
