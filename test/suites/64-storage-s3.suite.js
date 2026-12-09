import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startFakeS3 } from "../helpers/fake-services.js";

/* AUD-026: the S3 storage driver (production's) against a local S3-compatible server: the
   real AWS SDK client signs and sends every request. */

const BUCKET = "school-files";
const KEY = { accessKeyId: "AKIATESTFAKES3000001", secretAccessKey: "fake-secret-key-for-tests" };
const t = {};
const streamToBuffer = async stream => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
};

describe("storage: the S3 driver against an S3-compatible server (AUD-026)", () => {
  before(async () => {
    t.saved = { id: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY };
    process.env.AWS_ACCESS_KEY_ID = KEY.accessKeyId;
    process.env.AWS_SECRET_ACCESS_KEY = KEY.secretAccessKey;
    t.s3 = await startFakeS3({ accessKeyId: KEY.accessKeyId });
    const { createS3Driver } = await import("../../src/common/storage/s3.driver.js");
    t.create = (options = {}) =>
      createS3Driver({ s3Bucket: BUCKET, s3Region: "ap-south-1", s3Endpoint: t.s3.endpoint, ...options });
    t.driver = t.create();
  });

  after(async () => {
    await t.s3.close();
    for (const [name, value] of [
      ["AWS_ACCESS_KEY_ID", t.saved.id],
      ["AWS_SECRET_ACCESS_KEY", t.saved.secret]
    ])
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });

  it("uploads under the school's key, signed with the credentials, with its content type", async () => {
    const key = "tenant-a/student/s1/report.pdf";
    assert.deepEqual(await t.driver.put(key, Buffer.from("%PDF-1.4 hello"), { contentType: "application/pdf" }), {
      key
    });
    const stored = t.s3.objects.get(`/${BUCKET}/${key}`);
    assert.equal(stored.body.toString(), "%PDF-1.4 hello");
    assert.equal(stored.contentType, "application/pdf");
    assert.equal(stored.encryption, null, "S3-compatible endpoints get no SSE header by default");
    const put = t.s3.requests.findLast(r => r.method === "PUT");
    assert.match(put.headers.authorization, new RegExp(`Credential=${KEY.accessKeyId}/\\d{8}/ap-south-1/s3/`));
  });

  it("asks for server-side encryption when configured (AUD-065)", async () => {
    const encrypted = t.create({ s3ServerSideEncryption: "AES256" });
    await encrypted.put("tenant-a/general/sse.txt", Buffer.from("secret"), { contentType: "text/plain" });
    assert.equal(t.s3.objects.get(`/${BUCKET}/tenant-a/general/sse.txt`).encryption, "AES256");
  });

  it("gives a presigned download link that serves the bytes as an attachment, and expires", async () => {
    const url = await t.driver.signedUrl("tenant-a/student/s1/report.pdf", {
      fileName: "Report card.pdf",
      expiresInSeconds: 300
    });
    const signed = new URL(url);
    assert.equal(signed.searchParams.get("X-Amz-Expires"), "300");
    assert.ok(!url.includes(KEY.secretAccessKey));
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.equal(Buffer.from(await res.arrayBuffer()).toString(), "%PDF-1.4 hello");
    assert.equal(res.headers.get("content-disposition"), 'attachment; filename="Report%20card.pdf"');

    /* Without a file name: an attachment all the same, unless a PDF or an image (AUD-130) */
    const disposition = async options =>
      new URL(await t.driver.signedUrl("tenant-a/student/s1/report.pdf", options)).searchParams.get(
        "response-content-disposition"
      );
    assert.equal(await disposition({ contentType: "text/html" }), "attachment");
    assert.equal(await disposition({}), "attachment");
    assert.equal(await disposition({ contentType: "image/png" }), null);

    const shortLived = await t.driver.signedUrl("tenant-a/student/s1/report.pdf", { expiresInSeconds: 1 });
    await new Promise(resolve => setTimeout(resolve, 1300));
    assert.equal((await fetch(shortLived)).status, 403, "an expired link is refused");
    const tampered = url.replace(KEY.accessKeyId, "AKIASOMEONEELSE00001");
    assert.equal((await fetch(tampered)).status, 403);
  });

  it("streams an object back", async () => {
    const stream = await t.driver.getStream("tenant-a/student/s1/report.pdf");
    assert.equal((await streamToBuffer(stream)).toString(), "%PDF-1.4 hello");
  });

  it("deletes an object; a link to it then finds nothing", async () => {
    await t.driver.remove("tenant-a/student/s1/report.pdf");
    assert.ok(!t.s3.objects.has(`/${BUCKET}/tenant-a/student/s1/report.pdf`));
    const url = await t.driver.signedUrl("tenant-a/student/s1/report.pdf");
    assert.equal((await fetch(url)).status, 404);
    await assert.rejects(t.driver.getStream("tenant-a/student/s1/report.pdf"), /NoSuchKey|does not exist/);
  });

  it("retries a passing server error, and fails loudly on a lasting one or a refusal", async () => {
    t.s3.failNext(500, 1);
    await t.driver.put("tenant-a/general/retried.txt", Buffer.from("ok"), { contentType: "text/plain" });
    assert.ok(t.s3.objects.has(`/${BUCKET}/tenant-a/general/retried.txt`), "the SDK retried the 500");

    t.s3.failNext(500, 10);
    await assert.rejects(
      t.driver.put("tenant-a/general/lost.txt", Buffer.from("x"), { contentType: "text/plain" }),
      /InternalError|Injected failure|500/
    );
    assert.ok(!t.s3.objects.has(`/${BUCKET}/tenant-a/general/lost.txt`));

    t.s3.failNext(403, 1);
    await assert.rejects(t.driver.remove("tenant-a/general/retried.txt"), /AccessDenied|Injected failure/);
    assert.ok(t.s3.objects.has(`/${BUCKET}/tenant-a/general/retried.txt`), "nothing deleted");
  });

  it("refuses a configuration without a bucket or with an unknown encryption mode", async () => {
    const { createS3Driver } = await import("../../src/common/storage/s3.driver.js");
    assert.throws(() => createS3Driver({ s3Region: "ap-south-1" }), /requires S3_BUCKET/);
    assert.throws(() => t.create({ s3ServerSideEncryption: "ROT13" }), /S3_SSE must be AES256, aws:kms or none/);
  });
});
