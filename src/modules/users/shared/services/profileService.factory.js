import { eq, inArray } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { transaction } from "../../../../common/database/postgres.js";
import { accountService } from "../../accounts/index.js";
import { USER_SUMMARY_COLUMNS, toUserSummary } from "../constants/user.constants.js";
import { profileSearchCondition } from "../utils/search.util.js";

/* Service for a person profile (staff member, teacher, parent, student) that
   sits on top of a user account:
   - reads include the account summary as `user`
   - createWithAccount creates account + generated code + profile atomically

   nextCode(ctx, profile, { dbc }) returns the profile's generated code.
   sorts: the ?sort= fields of its list (createCrudService). */
export const createProfileService = ({ repository, entity, codeField, nextCode, sorts }) => {
  const withUser = { user: { columns: USER_SUMMARY_COLUMNS } };
  const base = createCrudService(repository, { entity, with: withUser, sorts });
  const { table } = repository;

  return {
    ...base,
    withUser,

    /* ?search=: the account's name, email or phone, or the profile's code (for pickers, which
       search as people type instead of loading everyone); extra conditions from the module */
    list: (ctx, { search, ...query } = {}, conditions = []) =>
      base.list(
        ctx,
        query,
        [
          ...conditions,
          search &&
            profileSearchCondition(ctx.tenantId, search, {
              userIdColumn: table.userId,
              codeColumns: [table[codeField]]
            })
        ].filter(Boolean)
      ),

    /* The profile behind a user account, or null */
    findByUserId: (ctx, userId) =>
      repository.findOne(ctx.tenantId, [eq(repository.table.userId, userId)], { with: withUser }),

    findManyByIds: (ctx, ids) =>
      ids.length ? repository.findMany(ctx.tenantId, { conditions: [inArray(repository.table.id, ids)] }) : [],

    /* For imports: profiles holding any of these codes (an employee code kept from the
       school's old records) -> [{ id, userId, code }] */
    findByCodes: async (ctx, codes) =>
      codes.length
        ? (await repository.findMany(ctx.tenantId, { conditions: [inArray(table[codeField], codes)] })).map(row => ({
            id: row.id,
            userId: row.userId,
            code: row[codeField]
          }))
        : [],

    /* Pass { dbc: tx } to run inside the caller's transaction. The code is generated; only an
       import moving a school's records in passes one (options.code, AUD-031). */
    createWithAccount: (ctx, { role, user, profile = {} }, { dbc, code: kept } = {}) => {
      const run = async tx => {
        const account = await accountService.createAccount(ctx, user, role, { dbc: tx });
        const code = kept ?? (await nextCode(ctx, profile, { dbc: tx }));
        const row = await repository.create(
          ctx.tenantId,
          { ...profile, userId: account.id, [codeField]: code },
          { dbc: tx }
        );
        return { ...row, user: toUserSummary(account) };
      };
      return dbc ? run(dbc) : transaction(run);
    }
  };
};
