import { SubmissionError } from "../services/submission-types";

/** A batch is a series of single-file requests. Bound multipart framing too, including chunked requests. */
export async function uploadFile(request: Request, maxBytes: number): Promise<File> {
  const contentType = request.headers.get("content-type");
  if (!contentType?.toLowerCase().startsWith("multipart/form-data;") || !request.body)
    throw new SubmissionError(415, "invalid-package");
  const maxBody = maxBytes + 64 * 1024;
  if (Number(request.headers.get("content-length")) > maxBody) throw new SubmissionError(413, "archive-limit");
  let received = 0;
  const stream = request.body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      received += chunk.length;
      if (received > maxBody) throw new SubmissionError(413, "archive-limit");
      controller.enqueue(chunk);
    },
  }));
  let form: FormData;
  try {
    form = await new Response(stream, { headers: { "content-type": contentType } }).formData();
  } catch {
    if (received > maxBody) throw new SubmissionError(413, "archive-limit");
    throw new SubmissionError(422, "invalid-package");
  }
  const file = form.get("file");
  if (!(file instanceof File) || !/\.tgz$/i.test(file.name) || Array.from(form.keys()).length !== 1)
    throw new SubmissionError(422, "invalid-package");
  return file;
}
