import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  agentConversations,
  agentMemory,
  agentSessions,
  createClient,
  gbpReviews,
  hydrateProjectSearchSnippets,
  insights,
  migrate,
  MIGRATION_VERSIONS,
  projects,
  queries,
  querySnapshots,
  researchRunQueries,
  researchRuns,
  runs,
  scanProjectSearchCandidates,
  searchAgentIndex,
  searchProjectIndex,
  socialMentions,
  type ProjectSearchCandidate,
} from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

const NOW = '2026-12-06T12:00:00.000Z'

function tempDb(prefix: string) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createClient(dbPath)
  onTestFinished(() => {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  return { db, dbPath }
}

function assertFtsIntegrity(db: ReturnType<typeof createClient>) {
  expect(() => {
    db.$client.exec(`INSERT INTO project_search_fts(project_search_fts) VALUES('integrity-check')`)
    db.$client.exec(`INSERT INTO agent_search_fts(agent_search_fts) VALUES('integrity-check')`)
  }).not.toThrow()
}

describe('migration 226: project-search-fts', () => {
  it('upgrades from v225, backfills Simple, Custom portfolio, and insight rows, and tolerates malformed JSON', () => {
    const { db } = tempDb('canonry-fts-upgrade-')
    const beforeV226 = MIGRATION_VERSIONS.filter(mv => mv.version < 226)
    migrate(db, beforeV226)

    insertLegacyProject(db, { id: 'p-upgrade', name: 'upgrade', displayName: 'Upgrade Co', createdAt: NOW })
    insertLegacyRow(db, 'queries', {
      id: 'q-simple',
      project_id: 'p-upgrade',
      query: 'enterprise observability tools',
      created_at: NOW,
    })
    insertLegacyRow(db, 'runs', {
      id: 'r-upgrade',
      project_id: 'p-upgrade',
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      created_at: NOW,
    })
    // Simple snapshot with NULL query_text (resolves via queries.query) and raw_response.searchQueries.
    insertLegacyRow(db, 'query_snapshots', {
      id: 'snap-simple',
      run_id: 'r-upgrade',
      query_id: 'q-simple',
      query_text: null,
      provider: 'gemini',
      citation_state: 'cited',
      answer_text: 'Upgrade Co leads observability benchmarks.',
      cited_domains: ['upgrade.example'],
      cited_urls: ['https://upgrade.example/guides/telemetry-benchmark'],
      competitor_overlap: [],
      raw_response: { searchQueries: ['best telemetry platforms'], internalNoiseKey: 'noise-blob-token' },
      created_at: NOW,
    })
    // Custom portfolio snapshot (query_id IS NULL, query_text set) with malformed raw_response and answer_evidence.searchQueries.
    insertLegacyRow(db, 'query_snapshots', {
      id: 'snap-custom',
      run_id: 'r-upgrade',
      query_id: null,
      query_text: 'luxury beachfront suites maui',
      measurement_execution_id: 'exec-maui-1',
      provider: 'openai',
      citation_state: 'not-cited',
      answer_text: 'Harbor Resorts Maui offers oceanfront suites.',
      cited_domains: [],
      competitor_overlap: [],
      raw_response: '{not valid json',
      answer_evidence: { searchQueries: ['maui beachfront resorts'] },
      created_at: NOW,
    })
    insertLegacyRow(db, 'insights', {
      id: 'ins-upgrade',
      project_id: 'p-upgrade',
      run_id: 'r-upgrade',
      type: 'opportunity',
      severity: 'high',
      title: 'Missing comparison table',
      query: 'enterprise observability tools',
      provider: 'gemini',
      recommendation: { action: 'Publish comparison matrix', target: '/compare', reason: 'Competitor holds top grounding slot.' },
      cause: { cause: 'Competitor citation lead', competitorDomain: 'rival-obs.example', details: 'Cited on benchmark pages.' },
      dismissed: 0,
      created_at: NOW,
    })
    insertLegacyRow(db, 'research_runs', {
      id: 'rr-upgrade',
      project_id: 'p-upgrade',
      status: 'completed',
      provider: 'openai',
      resolved_model: 'gpt-5',
      total_queries: 1,
      completed_queries: 1,
      failed_queries: 0,
      created_at: NOW,
    })
    insertLegacyRow(db, 'research_run_queries', {
      id: 'rq-upgrade',
      research_run_id: 'rr-upgrade',
      position: 0,
      query_text: 'cloud cost anomaly detection',
      status: 'completed',
      resolved_model: 'gpt-5',
      answer_text: 'FinOps leaders recommend real-time spend anomaly monitors.',
      grounding_sources: [],
      cited_domains: ['finops.example'],
      search_queries: ['finops telemetry query'],
      created_at: NOW,
    })
    insertLegacyRow(db, 'social_mentions', {
      id: 'sm-upgrade',
      project_id: 'p-upgrade',
      run_id: 'r-upgrade',
      platform: 'reddit',
      external_id: 't3_abc',
      external_url: 'https://reddit.com/r/devops/comments/abc',
      matched_query: 'observability stack',
      author_handle: 'u/sre_lead',
      content_title: 'Migrating our observability stack',
      content_text: 'We evaluated Upgrade Co for distributed tracing.',
      linked_urls: ['https://upgrade.example/tracing'],
      community: 'r/devops',
      hashtags: ['#tracing'],
      posted_at: NOW,
      created_at: NOW,
    })
    insertLegacyRow(db, 'gbp_reviews', {
      id: 'rev-upgrade',
      project_id: 'p-upgrade',
      location_name: 'accounts/1/locations/1',
      origin: 'gbp',
      review_name: 'accounts/1/locations/1/reviews/1',
      star_rating: 2,
      comment: 'Long parking wait time on weekends.',
      reviewer_name: 'Jordan Lee',
      update_time: NOW,
      reply_comment: 'Thanks Jordan, we expanded valet staffing.',
      first_seen_at: NOW,
      last_seen_at: NOW,
      alert_state: 'none',
    })
    insertLegacyRow(db, 'agent_memory', {
      id: 'mem-upgrade',
      project_id: 'p-upgrade',
      key: 'q4-launch-theme',
      value: 'Emphasize distributed tracing migration playbook.',
      source: 'user',
      created_at: NOW,
      updated_at: NOW,
    })
    insertLegacyRow(db, 'agent_conversations', {
      id: 'conv-upgrade',
      project_id: 'p-upgrade',
      title: 'Q4 visibility audit',
      system_prompt: 'sys',
      model_provider: 'openai',
      model_id: 'gpt-5',
      messages: [
        { role: 'user', content: 'Audit our tracing launch readiness' },
        { role: 'toolResult', content: [{ type: 'text', text: 'tool-result-secret-blob' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Prepared the launch checklist.' }] },
      ],
      follow_up_queue: [],
      created_at: NOW,
      updated_at: NOW,
    })

    // Upgrade through v226.
    migrate(db)
    assertFtsIntegrity(db)

    // Simple snapshot resolved query_text via queries.query, indexed searchQueries, excluded raw JSON noise.
    const simpleHits = searchProjectIndex(db, 'p-upgrade', 'telemetry platforms', { limit: 10 })
    expect(simpleHits.matches).toHaveLength(1)
    expect(simpleHits.matches[0]).toMatchObject({ docKind: 'snapshot', docId: 'snap-simple', matchedField: 'searchQueries' })

    const noiseHits = searchProjectIndex(db, 'p-upgrade', 'noise-blob-token', { limit: 10 })
    expect(noiseHits.matches).toHaveLength(0)

    // Custom portfolio snapshot (query_id IS NULL) indexed via runs.project_id + query_text + answer_evidence.searchQueries.
    const customHits = searchProjectIndex(db, 'p-upgrade', 'beachfront resorts', { limit: 10 })
    expect(customHits.matches).toHaveLength(1)
    expect(customHits.matches[0]).toMatchObject({ docKind: 'snapshot', docId: 'snap-custom', matchedField: 'searchQueries' })

    // Insight recommendation and cause flattened cleanly.
    const recHits = searchProjectIndex(db, 'p-upgrade', 'comparison matrix', { limit: 10 })
    expect(recHits.matches).toHaveLength(1)
    expect(recHits.matches[0]).toMatchObject({ docKind: 'insight', docId: 'ins-upgrade', matchedField: 'recommendation' })

    const causeHits = searchProjectIndex(db, 'p-upgrade', 'rival-obs.example', { limit: 10 })
    expect(causeHits.matches).toHaveLength(1)
    expect(causeHits.matches[0]).toMatchObject({ docKind: 'insight', docId: 'ins-upgrade', matchedField: 'cause' })

    // Phase 2 evidence kinds backfilled into project_search_fts.
    expect(searchProjectIndex(db, 'p-upgrade', 'finops telemetry', { limit: 10, kinds: ['research'] }).matches[0])
      .toMatchObject({ docKind: 'research', docId: 'rq-upgrade', matchedField: 'searchQueries' })
    expect(searchProjectIndex(db, 'p-upgrade', 'distributed tracing', { limit: 10, kinds: ['social'] }).matches[0])
      .toMatchObject({ docKind: 'social', docId: 'sm-upgrade', matchedField: 'contentText' })
    expect(searchProjectIndex(db, 'p-upgrade', 'valet staffing', { limit: 10, kinds: ['review'] }).matches[0])
      .toMatchObject({ docKind: 'review', docId: 'rev-upgrade', matchedField: 'reply' })

    // Admin-only Aero index backfilled cleanly, excludes toolResult payloads, and never leaks into project_search_fts.
    expect(searchAgentIndex(db, 'p-upgrade', 'migration playbook', { kinds: ['memory'], limit: 10 }).matches.map(m => m.docId))
      .toEqual(['mem-upgrade'])
    expect(searchAgentIndex(db, 'p-upgrade', 'launch checklist', { kinds: ['session', 'conversation'], limit: 10 }).matches.map(m => m.docId))
      .toEqual(['conv-upgrade'])
    expect(searchAgentIndex(db, 'p-upgrade', 'tool-result-secret-blob', { kinds: ['session', 'conversation'], limit: 10 }).matches)
      .toHaveLength(0)
    expect(searchProjectIndex(db, 'p-upgrade', 'migration playbook', { limit: 10 }).matches).toHaveLength(0)

    // Re-running v226 is a safe no-op.
    migrate(db)
    const docCount = (db.$client.prepare(`SELECT COUNT(*) AS n FROM project_search_docs WHERE project_id = 'p-upgrade'`).get() as { n: number }).n
    expect(docCount).toBe(6)
    const agentDocCount = (db.$client.prepare(`SELECT COUNT(*) AS n FROM agent_search_docs WHERE project_id = 'p-upgrade'`).get() as { n: number }).n
    expect(agentDocCount).toBe(2)
    assertFtsIntegrity(db)
  })

  it('keeps FTS5 synchronized across inserts, updates, query renames, run/project cascades, and VACUUM', () => {
    const { db } = tempDb('canonry-fts-sync-')
    migrate(db)

    db.insert(projects).values([
      { id: 'p-1', name: 'one', displayName: 'One', canonicalDomain: 'one.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW },
      { id: 'p-2', name: 'two', displayName: 'Two', canonicalDomain: 'two.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW },
    ]).run()
    db.insert(queries).values({ id: 'q-1', projectId: 'p-1', query: 'initial tracked phrase', createdAt: NOW }).run()
    db.insert(runs).values([
      { id: 'r-1', projectId: 'p-1', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW },
      { id: 'r-2', projectId: 'p-1', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW },
      { id: 'r-p2', projectId: 'p-2', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW },
    ]).run()
    db.insert(querySnapshots).values([
      { id: 's-1', runId: 'r-1', queryId: 'q-1', queryText: null, provider: 'gemini', citationState: 'cited', answerText: 'Alpha original answer.', citedDomains: ['one.example'], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW },
      { id: 's-2', runId: 'r-2', queryId: null, queryText: 'custom portfolio query', provider: 'openai', citationState: 'not-cited', answerText: 'Beta run two answer.', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW },
      { id: 's-p2', runId: 'r-p2', queryId: null, queryText: 'second project query', provider: 'gemini', citationState: 'cited', answerText: 'Gamma second project answer.', citedDomains: ['two.example'], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW },
    ]).run()
    db.insert(insights).values({
      id: 'i-1',
      projectId: 'p-1',
      runId: 'r-1',
      type: 'gain',
      severity: 'medium',
      title: 'Delta initial title',
      query: 'initial tracked phrase',
      provider: 'gemini',
      recommendation: { action: 'Keep momentum', reason: 'Strong citation.' },
      cause: null,
      dismissed: false,
      createdAt: NOW,
    }).run()
    assertFtsIntegrity(db)

    // Snapshot update replaces old indexed text.
    db.update(querySnapshots).set({ answerText: 'Alpha revised answer.' }).where(eq(querySnapshots.id, 's-1')).run()
    expect(searchProjectIndex(db, 'p-1', 'original', { limit: 10 }).matches).toHaveLength(0)
    expect(searchProjectIndex(db, 'p-1', 'revised', { limit: 10 }).matches.map(m => m.docId)).toEqual(['s-1'])

    // Updating queries.query propagates to snapshots whose query_text is NULL.
    db.update(queries).set({ query: 'renamed tracked phrase' }).where(eq(queries.id, 'q-1')).run()
    expect(searchProjectIndex(db, 'p-1', 'renamed', { limit: 10 }).matches.map(m => m.docId)).toEqual(['s-1'])

    // Insight update refreshes indexed title; non-text update (dismissed) keeps integrity intact.
    db.update(insights).set({ title: 'Delta updated title' }).where(eq(insights.id, 'i-1')).run()
    db.update(insights).set({ dismissed: true }).where(eq(insights.id, 'i-1')).run()
    expect(searchProjectIndex(db, 'p-1', 'Delta updated', { limit: 10 }).matches.map(m => m.docId)).toEqual(['i-1'])

    // VACUUM must preserve doc_rowid mapping and FTS5 integrity.
    db.$client.exec('VACUUM')
    assertFtsIntegrity(db)
    expect(searchProjectIndex(db, 'p-1', 'revised', { limit: 10 }).matches.map(m => m.docId)).toEqual(['s-1'])

    // Run deletion cascades to snapshots and insights and removes them from FTS5.
    db.delete(runs).where(eq(runs.id, 'r-1')).run()
    assertFtsIntegrity(db)
    expect(searchProjectIndex(db, 'p-1', 'revised', { limit: 10 }).matches).toHaveLength(0)
    expect(searchProjectIndex(db, 'p-1', 'Delta updated', { limit: 10 }).matches).toHaveLength(0)
    expect(searchProjectIndex(db, 'p-1', 'Beta', { limit: 10 }).matches.map(m => m.docId)).toEqual(['s-2'])

    // Project deletion cascades cleanly across runs -> query_snapshots + project_search_docs.
    db.delete(projects).where(eq(projects.id, 'p-1')).run()
    assertFtsIntegrity(db)
    expect(searchProjectIndex(db, 'p-1', 'Beta', { limit: 10 }).matches).toHaveLength(0)
    // Sibling project remains intact and searchable.
    expect(searchProjectIndex(db, 'p-2', 'Gamma', { limit: 10 }).matches.map(m => m.docId)).toEqual(['s-p2'])
  })

  it('isolates projects with identically tokenized IDs and never matches project_id as content', () => {
    const { db } = tempDb('canonry-fts-isolation-')
    migrate(db)

    // `proj-alpha` and `proj_alpha` both tokenize to `proj alpha` under unicode61.
    db.insert(projects).values([
      { id: 'proj-alpha', name: 'alpha-dash', displayName: 'Alpha Dash', canonicalDomain: 'dash.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW },
      { id: 'proj_alpha', name: 'alpha-under', displayName: 'Alpha Under', canonicalDomain: 'under.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW },
    ]).run()
    db.insert(runs).values([
      { id: 'r-dash', projectId: 'proj-alpha', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW },
      { id: 'r-under', projectId: 'proj_alpha', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW },
    ]).run()
    db.insert(querySnapshots).values([
      { id: 's-dash', runId: 'r-dash', queryId: null, queryText: 'cloud billing', provider: 'gemini', citationState: 'cited', answerText: 'First tenant mentions cloud billing and proj insights.', citedDomains: ['dash.example'], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW },
      { id: 's-under', runId: 'r-under', queryId: null, queryText: 'cloud billing', provider: 'gemini', citationState: 'cited', answerText: 'Second tenant mentions cloud billing too.', citedDomains: ['under.example'], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW },
    ]).run()

    // Searching `alpha` must NOT match `s-dash` merely because its project_id is `proj-alpha`.
    expect(searchProjectIndex(db, 'proj-alpha', 'alpha', { limit: 10 }).matches).toHaveLength(0)

    // Exact project_id WHERE guard keeps `proj-alpha` and `proj_alpha` strictly isolated.
    const dashHits = searchProjectIndex(db, 'proj-alpha', 'cloud billing', { limit: 10 })
    expect(dashHits.matches.map(m => m.docId)).toEqual(['s-dash'])
    // And `project_id`'s token `proj` must NOT cause `answerText` to highlight when searching a different field.
    const domainHits = searchProjectIndex(db, 'proj-alpha', 'dash.example', { limit: 10 })
    expect(domainHits.matches).toHaveLength(1)
    expect(domainHits.matches[0]).toMatchObject({ docId: 's-dash', matchedField: 'citedDomains' })
  })

  it('synchronizes research, social, review, and Aero memory/transcript triggers across updates, cascades, and VACUUM', () => {
    const { db } = tempDb('canonry-fts-phase2-sync-')
    migrate(db)

    db.insert(projects).values({ id: 'p-a', name: 'a', displayName: 'A', canonicalDomain: 'a.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
    db.insert(runs).values({ id: 'run-social', projectId: 'p-a', kind: 'social-monitor', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    db.insert(researchRuns).values({ id: 'rr-1', projectId: 'p-a', status: 'running', provider: 'openai', resolvedModel: 'gpt-5', totalQueries: 1, createdAt: NOW }).run()
    db.insert(researchRunQueries).values({ id: 'rq-1', researchRunId: 'rr-1', position: 0, queryText: 'solar microgrid roi', status: 'queued', resolvedModel: 'gpt-5', createdAt: NOW }).run()
    // Queued -> completed UPDATE populates answer_text and search_queries.
    db.update(researchRunQueries).set({
      status: 'completed',
      answerText: 'Commercial microgrids reach payback within four years.',
      searchQueries: ['microgrid payback period'],
      citedDomains: ['energy.example'],
    }).where(eq(researchRunQueries.id, 'rq-1')).run()
    db.insert(socialMentions).values({
      id: 'sm-1',
      projectId: 'p-a',
      runId: 'run-social',
      platform: 'x',
      externalId: 'x-1',
      externalUrl: 'https://x.com/user/status/1',
      contentText: 'Comparing battery storage vendors today.',
      community: 'cleantech',
      hashtags: ['#microgrid'],
      postedAt: NOW,
      createdAt: NOW,
    }).run()
    db.insert(gbpReviews).values({
      id: 'rev-1',
      projectId: 'p-a',
      locationName: 'loc/1',
      origin: 'gbp',
      reviewName: 'loc/1/reviews/1',
      starRating: 5,
      comment: 'Fast inverter installation by the crew.',
      reviewerName: 'Sam Patel',
      updateTime: NOW,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    }).run()
    db.insert(agentMemory).values({ id: 'm-1', projectId: 'p-a', key: 'solar-notes', value: 'Focus on payback calculator.', source: 'user', createdAt: NOW, updatedAt: NOW }).run()
    db.insert(agentSessions).values({
      id: 'sess-1',
      projectId: 'p-a',
      systemPrompt: 'sys',
      modelProvider: 'openai',
      modelId: 'gpt-5',
      messages: JSON.stringify([{ role: 'user', content: 'Review inverter warranty copy' }]),
      followUpQueue: '[]',
      createdAt: NOW,
      updatedAt: NOW,
    }).run()
    db.insert(agentConversations).values({
      id: 'conv-1',
      projectId: 'p-a',
      title: 'Battery pricing review',
      systemPrompt: 'sys',
      modelProvider: 'openai',
      modelId: 'gpt-5',
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Updated battery storage FAQ.' }] }],
      followUpQueue: [],
      createdAt: NOW,
      updatedAt: NOW,
    }).run()
    assertFtsIntegrity(db)

    expect(searchProjectIndex(db, 'p-a', 'payback period', { limit: 10 }).matches.map(m => m.docId)).toEqual(['rq-1'])
    expect(searchProjectIndex(db, 'p-a', 'battery storage', { limit: 10 }).matches.map(m => m.docId)).toEqual(['sm-1'])
    expect(searchProjectIndex(db, 'p-a', 'inverter installation', { limit: 10 }).matches.map(m => m.docId)).toEqual(['rev-1'])
    expect(searchAgentIndex(db, 'p-a', 'payback calculator', { kinds: ['memory'], limit: 10 }).matches.map(m => m.docId)).toEqual(['m-1'])
    expect(searchAgentIndex(db, 'p-a', 'inverter warranty', { kinds: ['session', 'conversation'], limit: 10 }).matches.map(m => m.docId)).toEqual(['sess-1'])
    expect(searchAgentIndex(db, 'p-a', 'battery storage', { kinds: ['session', 'conversation'], limit: 10 }).matches.map(m => m.docId)).toEqual(['conv-1'])

    // VACUUM + project cascade delete leave both FTS5 tables clean and intact.
    db.$client.exec('VACUUM')
    assertFtsIntegrity(db)
    db.delete(projects).where(eq(projects.id, 'p-a')).run()
    assertFtsIntegrity(db)
    expect(searchProjectIndex(db, 'p-a', 'payback', { limit: 10 }).matches).toHaveLength(0)
    expect(searchAgentIndex(db, 'p-a', 'payback', { kinds: ['memory', 'session', 'conversation'], limit: 10 }).matches).toHaveLength(0)
  })

  it('migrates and triggers cleanly when valid JSON transcripts contain legacy string elements or non-object scalars', () => {
    const { db } = tempDb('canonry-fts-legacy-transcripts-')
    migrate(db, MIGRATION_VERSIONS.filter(mv => mv.version < 226))

    insertLegacyRow(db, 'projects', {
      id: 'p-legacy',
      name: 'legacy',
      display_name: 'Legacy',
      canonical_domain: 'legacy.example',
      country: 'US',
      language: 'en',
      created_at: NOW,
      updated_at: NOW,
    })
    // Valid JSON array holding legacy plain strings, numbers, nulls, nested arrays,
    // mixed content block arrays, and toolResult blobs.
    insertLegacyRow(db, 'agent_sessions', {
      id: 'sess-legacy-strings',
      project_id: 'p-legacy',
      system_prompt: 'sys',
      model_provider: 'openai',
      model_id: 'gpt-5',
      messages: [
        'legacy plain transcript entry about solar rebates',
        42,
        null,
        [],
        { role: 'user', content: ['plain content block entry', 99, null, { type: 'text', text: 'structured user follow-up' }] },
        { role: 'toolResult', content: [{ type: 'text', text: 'hidden-tool-secret' }] },
      ],
      follow_up_queue: [],
      created_at: NOW,
      updated_at: NOW,
    })
    // Valid JSON scalar string in messages column (non-array).
    insertLegacyRow(db, 'agent_conversations', {
      id: 'conv-legacy-scalar',
      project_id: 'p-legacy',
      title: 'Legacy scalar transcript',
      system_prompt: 'sys',
      model_provider: 'openai',
      model_id: 'gpt-5',
      messages: '"plain-json-scalar-transcript"',
      follow_up_queue: [],
      created_at: NOW,
      updated_at: NOW,
    })

    // Upgrading through v226 must not abort with `malformed JSON`.
    migrate(db)
    assertFtsIntegrity(db)

    expect(searchAgentIndex(db, 'p-legacy', 'solar rebates', { kinds: ['session', 'conversation'], limit: 10 }).matches.map(m => m.docId))
      .toEqual(['sess-legacy-strings'])
    expect(searchAgentIndex(db, 'p-legacy', 'plain content block', { kinds: ['session', 'conversation'], limit: 10 }).matches.map(m => m.docId))
      .toEqual(['sess-legacy-strings'])
    expect(searchAgentIndex(db, 'p-legacy', 'structured user', { kinds: ['session', 'conversation'], limit: 10 }).matches.map(m => m.docId))
      .toEqual(['sess-legacy-strings'])
    expect(searchAgentIndex(db, 'p-legacy', 'hidden-tool-secret', { kinds: ['session', 'conversation'], limit: 10 }).matches)
      .toHaveLength(0)

    // Live AFTER UPDATE trigger also tolerates legacy string elements cleanly.
    db.update(agentSessions).set({
      messages: JSON.stringify(['updated legacy geothermal transcript', 7, { role: 'assistant', content: ['geothermal checklist'] }]),
      updatedAt: '2026-06-02T00:00:00.000Z',
    }).where(eq(agentSessions.id, 'sess-legacy-strings')).run()
    assertFtsIntegrity(db)
    expect(searchAgentIndex(db, 'p-legacy', 'geothermal checklist', { kinds: ['session', 'conversation'], limit: 10 }).matches.map(m => m.docId))
      .toEqual(['sess-legacy-strings'])
  })

  it('backfills and maintains normalized provider in project_search_docs and pushes provider filtering into single-pass FTS5 scans', () => {
    const { db } = tempDb('canonry-fts-provider-pushdown-')
    migrate(db, MIGRATION_VERSIONS.filter(mv => mv.version < 226))

    insertLegacyProject(db, {
      id: 'p-prov',
      name: 'prov',
      displayName: 'Prov',
      canonicalDomain: 'prov.example',
      createdAt: NOW,
      updatedAt: NOW,
    })
    insertLegacyRow(db, 'runs', {
      id: 'r-prov',
      project_id: 'p-prov',
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      created_at: NOW,
    })
    insertLegacyRow(db, 'query_snapshots', {
      id: 's-openai',
      run_id: 'r-prov',
      query_id: null,
      query_text: 'telemetry platform',
      provider: ' OpenAI ',
      citation_state: 'cited',
      answer_text: 'Telemetry overview from OpenAI.',
      cited_domains: ['prov.example'],
      competitor_overlap: [],
      recommended_competitors: [],
      created_at: NOW,
    })
    insertLegacyRow(db, 'insights', {
      id: 'i-gemini',
      project_id: 'p-prov',
      run_id: 'r-prov',
      type: 'gain',
      severity: 'medium',
      title: 'Telemetry citation gain',
      query: 'telemetry platform',
      provider: 'GEMINI',
      recommendation: { action: 'Keep publishing telemetry benchmarks.' },
      dismissed: 0,
      created_at: NOW,
    })
    insertLegacyRow(db, 'research_runs', {
      id: 'rr-claude',
      project_id: 'p-prov',
      status: 'completed',
      provider: 'Claude',
      resolved_model: 'claude-sonnet-4-6',
      total_queries: 1,
      completed_queries: 1,
      created_at: NOW,
    })
    insertLegacyRow(db, 'research_run_queries', {
      id: 'rq-claude',
      research_run_id: 'rr-claude',
      position: 0,
      query_text: 'telemetry benchmarks',
      status: 'completed',
      resolved_model: 'claude-sonnet-4-6',
      answer_text: 'Claude telemetry benchmark summary.',
      created_at: NOW,
    })

    migrate(db)
    assertFtsIntegrity(db)

    // Backfilled provider values are normalized lowercase and filterable in SQL.
    expect(searchProjectIndex(db, 'p-prov', 'telemetry', { limit: 10, provider: 'openai' }).matches.map(m => m.docId)).toEqual(['s-openai'])
    expect(searchProjectIndex(db, 'p-prov', 'telemetry', { limit: 10, provider: 'gemini' }).matches.map(m => m.docId)).toEqual(['i-gemini'])
    expect(searchProjectIndex(db, 'p-prov', 'telemetry', { limit: 10, provider: 'claude' }).matches.map(m => m.docId)).toEqual(['rq-claude'])
    expect(searchProjectIndex(db, 'p-prov', 'telemetry', { limit: 10, provider: 'perplexity' }).matches).toEqual([])

    // Live UPDATE OF provider refreshes project_search_docs.provider.
    db.update(querySnapshots).set({ provider: 'perplexity' }).where(eq(querySnapshots.id, 's-openai')).run()
    expect(searchProjectIndex(db, 'p-prov', 'telemetry', { limit: 10, provider: 'openai' }).matches).toEqual([])
    expect(searchProjectIndex(db, 'p-prov', 'telemetry', { limit: 10, provider: 'perplexity' }).matches.map(m => m.docId)).toEqual(['s-openai'])

    // Single-pass cursor supports early termination and hydrates exact winning snippets.
    const collected: ProjectSearchCandidate[] = []
    let batchCount = 0
    scanProjectSearchCandidates(
      db,
      'p-prov',
      'telemetry',
      { batchSize: 1 },
      (batch) => {
        batchCount += 1
        collected.push(...batch)
        return collected.length < 2
      },
    )
    expect(batchCount).toBe(2)
    expect(collected).toHaveLength(2)
    const snippets = hydrateProjectSearchSnippets(db, 'p-prov', 'telemetry', collected)
    expect(snippets.size).toBe(2)
    for (const candidate of collected) {
      expect(snippets.get(candidate.docRowid)?.docId).toBe(candidate.docId)
    }
  })
})
