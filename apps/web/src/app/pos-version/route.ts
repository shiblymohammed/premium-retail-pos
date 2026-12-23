export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ version: process.env.POS_BUILD_ID }, {
    headers: { 'Cache-Control': 'no-store, max-age=0' },
  });
}
