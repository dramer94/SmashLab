import type { AiMarkdownConfig } from './serve-markdown'

/**
 * Text (markdown) version of our PUBLIC pages. Same content as the HTML, no cloaking.
 * Shared source: ~/Claude-work/ai-visibility/shared/ (see AGENTS.md "AI text version").
 */
export const aiMarkdownConfig: AiMarkdownConfig = {
  canonicalOrigin: 'https://smashlab.vacabc.my',
  hosts: ['smashlab.vacabc.my'],
  // robots.txt allows everything; /api is never a page. Nothing else is private on this site.
  deny: ['/api'],
}
