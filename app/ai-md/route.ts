import { serveMarkdown } from '@/lib/ai-markdown/serve-markdown'
import { aiMarkdownConfig } from '@/lib/ai-markdown/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  return serveMarkdown(request, aiMarkdownConfig)
}
