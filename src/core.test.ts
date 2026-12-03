import { assert, test } from 'orca/testing'
import {
  cleanTopic,
  isProjectRoot,
  normalize,
  parseAliases,
  planAll,
  projectPrefix,
  shortHash,
  topicFromBranch,
  topicFromFolder,
  type NameRecord,
  type Options,
  type Workspace
} from './core.ts'

const options: Options = { standbyNames: false, standbyLabel: '待命工作区', aliases: { 'Infra_v2': 'CloudNode' } }
const suffix = () => 'ff348d15'
const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w1',
  kind: 'folder',
  name: 'blobfish',
  project: 'Mac',
  path: '/Users/me/worktrees/w1',
  branch: null,
  hostId: 'local',
  ...over
})
/** Plans with every workspace auto-renameable except those in `baseline`. */
const plan = (list: Workspace[], opts: Partial<{ baseline: string[]; records: Record<string, NameRecord>; options: Options }> = {}) =>
  planAll(
    list,
    new Set(list.map((w) => w.id).filter((id) => !(opts.baseline ?? []).includes(id))),
    opts.records ?? {},
    opts.options ?? options,
    suffix
  )

test('normalize spaces Han and Latin text and tightens the separator', () => {
  assert.equal(normalize('  Mac | 相机Pro任务  '), 'Mac｜相机 Pro 任务')
  assert.equal(normalize('FCP调色'), 'FCP 调色')
})

test('aliases parse one per line and report bad lines', () => {
  const { aliases, errors } = parseAliases('# comment\nmy-api-v2 = API\n\nbroken line\nFCP调色 = FCP 调色\nx = a｜b')
  assert.deepEqual({ ...aliases }, { 'my-api-v2': 'API', 'FCP调色': 'FCP 调色' })
  assert.deepEqual(errors, [
    { line: 4, text: 'broken line' },
    { line: 6, text: 'x = a｜b' }
  ])
  const empty = parseAliases(undefined)
  assert.deepEqual([{ ...empty.aliases }, empty.errors], [{}, []])
})

test('project prefix uses the alias, else the head of the project name', () => {
  assert.equal(projectPrefix('Infra_v2', options.aliases), 'CloudNode')
  assert.equal(projectPrefix('FX3｜FX5 & FX6 系统研究', {}), 'FX3')
  assert.equal(projectPrefix('Orca', {}), 'Orca')
})

test('topics drop openers, attachments and trailing punctuation, and stay short', () => {
  assert.equal(cleanTopic('[Image #1] 请帮我修复登录页的报错！'), '修复登录页的报错')
  assert.equal(cleanTopic('Please help me fix the auth token refresh.'), 'fix the auth token refresh')
  assert.equal(cleanTopic('为什么这边还是有这么多报错，你们联合一起去调查一下问题所在并且给出修复方案'), '为什么这边还是有这么多报错 你们联合一起去调查一')
  assert.equal(cleanTopic('Refactor the entire workspace naming pipeline so it uses official APIs only'), 'Refactor the entire workspace naming')
  assert.equal(cleanTopic('blobfish'), '')
  assert.equal(cleanTopic('New chat'), '')
  assert.equal(cleanTopic('see https://example.com/x for details'), '')
})

test('branch topics come from the last segment, without a trailing date', () => {
  assert.equal(topicFromBranch('claude/ui-motion-redesign-20261113'), 'Ui motion redesign')
  assert.equal(topicFromBranch('refs/heads/feature/login-page'), 'Login page')
  assert.equal(topicFromBranch(null), '')
})

test('a new workspace waits on its slug, then takes Orca’s agent title with the project prefix', () => {
  const waiting = plan([ws({})])
  assert.deepEqual(waiting.auto, [])
  assert.deepEqual(waiting.waiting, ['w1'])

  const titled = plan([ws({ name: 'Fix auth token refresh', project: 'Infra_v2' })])
  assert.deepEqual(titled.auto, [
    { id: 'w1', before: 'Fix auth token refresh', after: 'CloudNode｜Fix auth token refresh', reason: 'agent-title', stage: 'final' }
  ])

  const chinese = plan([ws({ name: '多任务调度与缓存优化' })])
  assert.equal(chinese.auto[0].after, 'Mac｜多任务调度与缓存优化')
})

test('a worktree is named from a meaningful branch, never from a random one', () => {
  const login = plan([ws({ kind: 'worktree', name: 'feature/login-page', branch: 'feature/login-page' })])
  assert.equal(login.auto[0].after, 'Mac｜Login page')
  assert.equal(login.auto[0].reason, 'branch')
  const random = plan([ws({ kind: 'worktree', name: 'codex/mojarra', branch: 'codex/mojarra' })])
  assert.deepEqual(random.auto, [])
  assert.deepEqual(random.waiting, ['w1'])
})

test('generic, alias and other-project prefixes are replaced; deliberate ones are kept word for word', () => {
  const list = [
    ws({ id: 'a', name: 'Agent｜Fix Auth Token Refresh', project: 'Infra_v2' }),
    ws({ id: 'b', name: 'Infra_v2｜报错原因联合排查', project: 'Infra_v2' }),
    ws({ id: 'c', name: 'Mac｜项目缓存清理', project: 'Infra_v2' }),
    ws({ id: 'd', name: '随手记｜一些想法', project: 'Infra_v2' }),
    ws({ id: 'e', name: 'CloudNode｜A very long topic that should never be truncated by the plugin at all', project: 'Infra_v2' }),
    ws({ id: 'f', name: 'Mac｜kept', project: 'Mac' })
  ]
  const result = plan(list)
  assert.deepEqual(
    result.auto.map((c) => [c.id, c.after]),
    [
      ['a', 'CloudNode｜Fix Auth Token Refresh'],
      ['b', 'CloudNode｜报错原因联合排查'],
      ['c', 'CloudNode｜项目缓存清理']
    ]
  )
})

test('standby names are opt-in and only for new workspaces', () => {
  const on = { ...options, standbyNames: true }
  assert.equal(plan([ws({})], { options: on }).auto[0].after, 'Mac｜待命工作区 ff348d15')
  assert.deepEqual(plan([ws({})], { options: on, baseline: ['w1'] }).suggestions, [])
  const standby = plan([ws({ name: 'Mac｜待命工作区 ff348d15' })], {
    options: on,
    records: { w1: { name: 'Mac｜待命工作区 ff348d15', stage: 'standby', at: 1 } }
  })
  assert.deepEqual(standby.auto, [])
  // A standby name replaced Orca's title, so nothing is waited for.
  assert.deepEqual(standby.waiting, [])
})

test('workspaces from before the plugin started only get suggestions', () => {
  const result = plan([ws({ name: 'Fix auth token refresh' })], { baseline: ['w1'] })
  assert.deepEqual(result.auto, [])
  assert.equal(result.suggestions[0].after, 'Mac｜Fix auth token refresh')
})

test('a rename by a person locks the workspace, and locked or final ones are left alone', () => {
  const renamed = plan([ws({ name: 'My own name' })], { records: { w1: { name: 'Mac｜Fix auth', stage: 'final', at: 1 } } })
  assert.deepEqual(renamed.locks, ['w1'])
  assert.deepEqual(renamed.auto, [])
  const locked = plan([ws({ name: 'Agent｜Something else' })], {
    records: { w1: { name: 'Agent｜Something else', stage: 'final', at: 1, locked: true } }
  })
  assert.deepEqual([locked.auto, locked.locks, locked.suggestions], [[], [], []])
})

test('project checkouts and root folders are never renamed', () => {
  assert.equal(isProjectRoot(ws({ kind: 'worktree', name: 'main', branch: 'main' })), true)
  assert.equal(isProjectRoot(ws({ name: 'mac', project: 'Mac' })), true)
  assert.equal(isProjectRoot(ws({ kind: 'worktree', name: 'x', branch: 'codex/x' })), false)
  const result = plan([ws({ kind: 'worktree', name: 'Fix auth token refresh', branch: 'main' }), ws({ id: 'g', project: null })])
  assert.deepEqual([result.auto, result.waiting], [[], []])
})

test('standby ids are stable 8-digit hex', () => {
  assert.equal(shortHash('w1'), shortHash('w1'))
  assert.match(shortHash('identity:wt2:local:5768dc78'), /^[0-9a-f]{8}$/)
  assert.notEqual(shortHash('a'), shortHash('b'))
})

test('a half-width bar reads like the full-width one', () => {
  const result = plan([ws({ id: 'a', name: 'Agent | Fix flaky tests' }), ws({ id: 'b', name: 'API | Token refresh' })])
  assert.deepEqual(result.auto.map((c) => [c.id, c.after]), [['a', 'Mac｜Fix flaky tests']])
})

test('inherited object keys are never read as aliases or records', () => {
  assert.equal(projectPrefix('constructor', {}), 'constructor')
  assert.equal(projectPrefix('toString', parseAliases('').aliases), 'toString')
  const result = plan([ws({ name: 'constructor｜Some topic here', project: 'Mac' }), ws({ id: 'toString', name: 'blobfish' })])
  assert.deepEqual([result.auto, result.locks], [[], []])
})

test('titles in other scripts are named too', () => {
  assert.equal(plan([ws({ name: 'Исправить обновление токена' })]).auto[0].after, 'Mac｜Исправить обновление токена')
  assert.equal(plan([ws({ name: '토큰갱신수정' })]).auto[0].after, 'Mac｜토큰갱신수정')
  assert.deepEqual(plan([ws({ name: 'Исправить' })]).auto, [])
})

test('a checkout in the project’s own folder is never renamed, whatever its branch', () => {
  const checkout = ws({ kind: 'worktree', name: 'feature/login-page', branch: 'feature/login-page', path: '/Users/me/Projects/Mac' })
  assert.equal(isProjectRoot(checkout), true)
  assert.deepEqual(plan([checkout]).auto, [])
})

test('same-directory folder sessions reported as branchless worktrees are not roots', () => {
  const session = ws({ kind: 'worktree', path: '/Users/me/Projects/Mac', branch: null, name: '修复插件命名' })
  assert.equal(isProjectRoot(session), false)
  assert.equal(plan([session]).auto[0].after, 'Mac｜修复插件命名')
  assert.equal(isProjectRoot({ ...session, name: 'Mac' }), true)
})

test('dashed folder workspace names supply topics without a Git branch', () => {
  assert.equal(plan([ws({ name: 'naming-guard-fix' })]).auto[0].after, 'Mac｜Naming guard fix')
})

test('English and Chinese creation placeholders wait instead of becoming final topics', () => {
  for (const name of ['New workspace', 'Untitled chat 2', '新建工作区', '未命名会话']) {
    assert.deepEqual(plan([ws({ name })]).waiting, ['w1'])
    assert.equal(plan([ws({ name })], { options: { ...options, standbyNames: true } }).auto[0].stage, 'standby')
  }
})


test('a plugin-owned standby promotes to a later branch topic outside the auto window', () => {
  const oldName = 'Mac｜待命工作区 1234abcd'
  const work = ws({ kind: 'worktree', name: oldName, branch: 'codex/fix-login' })
  const records = { w1: { name: oldName, stage: 'standby' as const, at: 1 } }
  const result = plan([work], { baseline: ['w1'], records })
  assert.equal(result.auto[0].after, 'Mac｜Fix login')
  assert.equal(result.auto[0].before, oldName)
  assert.equal(result.auto[0].stage, 'final')
  assert.deepEqual(plan([{ ...work, name: 'My manual name' }], { records }).auto, [])
  assert.deepEqual(plan([work], { records: { w1: { ...records.w1, locked: true } } }).auto, [])
})

test('unowned standby names and owned standby without a title stay untouched', () => {
  const name = 'Mac｜待命工作区 1234abcd'
  const work = ws({ name })
  assert.deepEqual(plan([work]).auto, [])
  assert.deepEqual(plan([work], { options: { ...options, standbyNames: true }, records: { w1: { name, stage: 'standby', at: 1 } } }).auto, [])
})

test('detached worktrees without a branch or title fall back to meaningful folder basenames', () => {
  const dashed = plan([ws({ kind: 'worktree', name: 'HEAD', branch: null, path: '/Users/me/Worktrees/Mac/adaptive-fusion' })])
  assert.deepEqual(dashed.auto, [
    { id: 'w1', before: 'HEAD', after: 'Mac｜Adaptive fusion', reason: 'folder', stage: 'final' }
  ])

  const prefixedZh = plan([ws({ kind: 'worktree', project: 'Phayen', name: 'blobfish', branch: null, path: '/Users/me/Worktrees/Phayen/Phayen-Live照片同步延迟' })])
  assert.equal(prefixedZh.auto[0].after, 'Phayen｜Live 照片同步延迟')
  assert.equal(prefixedZh.auto[0].reason, 'folder')

  const aliasZh = plan(
    [ws({ kind: 'worktree', project: 'orca-multi-agent-blueprint', name: 'HEAD', branch: null, path: '/Users/me/Worktrees/Orca多智能体-治理自检与精简' })],
    { options: { ...options, aliases: parseAliases('orca-multi-agent-blueprint = Orca多智能体').aliases } }
  )
  assert.equal(aliasZh.auto[0].after, 'Orca 多智能体｜治理自检与精简')

  // Historical detached worktrees only appear under suggestions, never auto-renamed.
  const baseline = plan([ws({ kind: 'worktree', name: 'HEAD', branch: null, path: '/Users/me/Worktrees/Mac/adaptive-fusion' })], { baseline: ['w1'] })
  assert.deepEqual(baseline.auto, [])
  assert.equal(baseline.suggestions[0].after, 'Mac｜Adaptive fusion')
  assert.equal(baseline.suggestions[0].reason, 'folder')
})

test('folder fallback skips project roots, random slugs, subagents and branched worktrees, and yields to chat titles', () => {
  assert.equal(topicFromFolder('/Users/me/Projects/workspace-naming-guard', 'Workspace Naming Guard', 'Naming'), '')
  assert.equal(topicFromFolder('/Users/me/Projects/Mac', 'Mac', 'Mac'), '')
  assert.equal(topicFromFolder('/Users/me/Worktrees/Mac/gourami', 'Mac', 'Mac'), '')
  assert.equal(topicFromFolder('/Users/me/Worktrees/G/.claude/worktrees/agent-ae93b5386c5ce67bb', 'G', 'G'), '')

  // Same-directory branchless session must stay waiting instead of naming itself after the project folder.
  const sameDir = plan([ws({ kind: 'worktree', project: 'Workspace Naming Guard', name: 'blobfish', branch: null, path: '/Users/me/Projects/workspace-naming-guard' })])
  assert.deepEqual(sameDir.auto, [])
  assert.deepEqual(sameDir.waiting, ['w1'])

  // A random branch keeps waiting instead of using the folder basename.
  const randomBranch = plan([ws({ kind: 'worktree', name: 'codex/mojarra', branch: 'codex/mojarra', path: '/Users/me/Worktrees/Mac/adaptive-fusion' })])
  assert.deepEqual(randomBranch.auto, [])
  assert.deepEqual(randomBranch.waiting, ['w1'])

  // A provisional folder name promotes to a later chat title, while a manual rename locks it.
  const promoted = plan(
    [ws({ kind: 'worktree', name: 'Mac｜Adaptive fusion', branch: null, path: '/Users/me/Worktrees/Mac/adaptive-fusion', chatTitle: { title: '修复缓存雪崩', sourceKey: 'c1' } })],
    { records: { w1: { name: 'Mac｜Adaptive fusion', stage: 'final', at: 1, source: 'folder' } } }
  )
  assert.equal(promoted.auto[0].after, 'Mac｜修复缓存雪崩')
  assert.equal(promoted.auto[0].reason, 'chat-title')

  const manual = plan(
    [ws({ kind: 'worktree', name: '我的自定义名称', branch: null, path: '/Users/me/Worktrees/Mac/adaptive-fusion', chatTitle: { title: '修复缓存雪崩', sourceKey: 'c1' } })],
    { records: { w1: { name: 'Mac｜Adaptive fusion', stage: 'final', at: 1, source: 'folder' } } }
  )
  assert.deepEqual(manual.locks, ['w1'])
  assert.deepEqual(manual.auto, [])
})
