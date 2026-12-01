// What a path that does not exist answers under /api: a bare 404, for every method. The AI assistant
// endpoint answers with this while it is switched off, and every other /api path nothing serves answers
// with it too (src/app/api/[...absent]/route.ts), so the two cannot be told apart. One function, so they
// stay the same.
export function absentResponse(): Response {
  return new Response(null, { status: 404 })
}
