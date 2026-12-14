import assert from 'node:assert/strict'
import { test } from 'node:test'
import markdown from '../src/markdown.cjs'

const { renderMarkdown, mdSafeUrl } = markdown

test('release notes close adjacent lists and keep an unfinished code fence literal', () => {
  const html = renderMarkdown([
    '## 更新',
    '- 修复 **配色**',
    '- ~~旧入口~~',
    '1. 打开 `设置`',
    '> 保留配置',
    '---',
    '```',
    '示例',
    '```',
    '',
    '保存后',
    '*重启*',
    '```',
    '**示例** <img>',
  ].join('\n'))

  assert.equal(html, [
    '<h2>更新</h2>',
    '<ul><li>修复 <strong>配色</strong></li><li><del>旧入口</del></li></ul>',
    '<ol><li>打开 <code>设置</code></li></ol>',
    '<blockquote>保留配置</blockquote>',
    '<hr>',
    '<pre><code>示例</code></pre>',
    '<p>保存后<br><em>重启</em></p>',
    '<pre><code>**示例** &lt;img&gt;</code></pre>',
  ].join(''))
})

test('untrusted notes escape HTML and restrict link destinations and opener access', () => {
  const html = renderMarkdown([
    `**<script>"&'</script>**`,
    '[脚本](JaVaScRiPt:alert) [数据](data:text/html,abc) [相对](//host/path)',
    '[文档](https://example.org) [邮件](mailto:pet@example.org)',
  ].join('\n'))

  assert.ok(html.includes('<strong>&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;</strong>'))
  assert.doesNotMatch(html, /<script\b/i)
  const links = [...html.matchAll(/<a href="([^"]*)" target="_blank" rel="noopener noreferrer">/g)]
  assert.deepEqual(links.map((match) => match[1]), ['#', '#', '#', 'https://example.org', 'mailto:pet@example.org'])
  assert.equal(mdSafeUrl(' HTTP://host/"onload="x '), 'HTTP://host/%22onload=%22x')
})
