/* Response bodies as JSON, with secret columns left out even if a query (e.g. a relation
   `with: { user: true }`) selects them by mistake. The body is serialised once as it is;
   only when it names a secret key is it serialised again without them, so no replacer
   function runs for every key of every response (AUD-156). */
const SECRET_FIELDS = new Set(["passwordHash", "refreshHash", "previousRefreshHash", "tokenHash"]);
/* A key as JSON.stringify writes it; inside a string value its quotes would be escaped */
const SECRET_KEY = new RegExp(`"(${[...SECRET_FIELDS].join("|")})":`);
const withoutSecrets = (key, value) => (SECRET_FIELDS.has(key) ? undefined : value);

export const toJson = body => {
  const text = JSON.stringify(body);
  return text !== undefined && SECRET_KEY.test(text) ? JSON.stringify(body, withoutSecrets) : text;
};
