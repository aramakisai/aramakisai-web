// 検証用: Cloud Run 上でだけ 503 を返す (CI のテストは K_SERVICE 未設定で通る)
export function GET() {
  if (process.env.K_SERVICE) return Response.json({ status: 'ng' }, { status: 503 })
  return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } })
}
// verify 4-x
