// Equivalence of complete languages over JS character sets. Each side becomes
// a minimal deterministic automaton. A mismatch has a concrete witness.
import assert from 'node:assert/strict'
import refa from 'refa'
import * as contracts from '../../packages/contracts/src/index.ts'

const { DFA, JS, NFA, getIntersectionWords } = refa

function compile(parser, anchored) {
  const { expression, maxCharacter } = parser.parse({ assertions: 'unknown', backreferences: 'throw', simplify: false })
  if (anchored) {
    assert.match(parser.ast.flags.raw, /^[iu]*$/, 'Expected a stateless whole-string validator')
    assert.equal(expression.alternatives.length, 1, 'Top-level alternatives can bypass anchors')
    const [{ elements }] = expression.alternatives
    const start = elements.shift()
    const end = elements.pop()
    assert.ok(start?.type === 'Unknown' && start.id === '^' && end?.type === 'Unknown' && end.id === '$',
      'Missing whole-string anchors on ' + parser.literal.source)
  }
  // No remaining assertions, backreferences or unsupported constructs.
  const dfa = DFA.fromFA(NFA.fromRegex(expression, { maxCharacter }, { unknowns: 'throw', assertions: 'throw' }))
  dfa.minimize()
  return dfa
}

export function verifyLanguage(label, literal, grammar) {
  const parser = JS.Parser.fromLiteral(literal)
  const actual = compile(parser, true)
  const expected = compile(JS.Parser.fromLiteral({ source: grammar, flags: parser.flags.unicode ? 'u' : '' }), false)
  if (actual.structurallyEqual(expected)) return
  for (const [positive, negative, problem] of [[actual, expected, 'accepts'], [expected, actual, 'rejects']]) {
    const complement = negative.copy()
    complement.complement()
    const word = getIntersectionWords(positive, complement).next().value
    if (word) assert.fail(label + ' incorrectly ' + problem + ' ' + JSON.stringify(String.fromCodePoint(...word)))
  }
  assert.fail('Could not establish equivalence of ' + label)
}

const padded = (first, count) => '(?:' + Array.from({ length: count }, (_, i) => String(first + i).padStart(2, '0')).join('|') + ')'
const hex = '[0-9a-f]'
const id = '[1-9][0-9]{0,29}'
const account = 'accounts/' + id
const location = 'locations/' + id
const resource = account + '/' + location + '/'
const stable = ['[A-Za-z0-9][A-Za-z0-9_.~-]*', 1, 128]
const webflowId = '[0-9A-Fa-f]{24}'
const webflowSlug = '[a-z0-9](?:-?[a-z0-9])*'
const wordpressSlug = '(?:%' + hex + hex + '|[a-z0-9_-])+'
const checksum = hex + '{64}'

// Each key identifies the exported schema and the actual field, including both
// sides of handoffs. Bounds are separate from the language of the regex itself.
const specifications = [
  ['calendarRecurrence.time', padded(0, 24) + ':' + padded(0, 60)],
  ['reportMonth', '[1-9][0-9]{3}-' + padded(1, 12)],
  ['configMetadata.name', '[a-z0-9]+(?:-+[a-z0-9]+)*', 1, 63],
  ['createUserRequest.name userName', '[A-Za-z0-9][A-Za-z0-9._-]{0,63}'],
  ['measurementStableKey measurementV2StableKey researchRunScope.key researchScopeSelection.key webAnalyticsConnectRequest.targetKey webAnalyticsSyncRequest.targetKey', ...stable],
  ['gbpAccountName gbpLiveReviews.accountName gbpLocalPostCreate.accountName gbpReviewReplyRequest.accountName', account],
  ['gbpLocationName gbpLiveReviews.locationName gbpLocalPostCreate.locationName gbpReviewReplyRequest.locationName', location],
  ['gbpLocalPostName gbpLocalPostDto.name', resource + 'localPosts/[A-Za-z0-9_-]{1,200}'],
  ['gbpReviewName gbpReviewReplyRequest.reviewName gbpReviewReplyAttempt.reviewName gbpReviewReplyLookup.reviewName gbpReviewReplyReceipt.reviewName', resource + 'reviews/[A-Za-z0-9_-]{1,200}'],
  ['gbpLocalPostContent.languageCode', '[a-z][a-z](?:-[A-Z][A-Z])?'],
  ['webflowSiteId webflowCmsImageAssignment.assetId webflowConnectRequest.siteId webflowConnectionRecord.siteId webflowOnboardDto.siteId webflowUploadAssetRequest.folderId', webflowId],
  ['webflowAssetsQuery.id webflowInventoryQuery.id webflowItemsQuery.id webflowPagesQuery.id webflowSeoPageQuery.id', '[A-Za-z0-9_-]+', 1, 128],
  ['webflowCreateDraft.localeId webflowDraftPreviewQuery.localeId webflowPublishItemRequest.localeId webflowSchemaCheckQuery.localeId webflowUnpublishItemRequest.localeId webflowUpdateDraft.localeId', '[A-Za-z0-9_-]+', 1, 128],
  ['webflowDraftPreview.itemId webflowDraftPreview.collectionId webflowDraftPreview.cmsLocaleId webflowDraftReceipt.itemId webflowDraftReceipt.collectionId webflowDraftReceipt.cmsLocaleId', '[A-Za-z0-9_-]+', 1, 128],
  ['webflowResourceId webflowPublishItemDto.collectionId webflowPublishItemDto.itemId webflowUnpublishItemDto.collectionId webflowUnpublishItemDto.itemId', '[A-Za-z0-9_-]+', 1, 128],
  ['webflowCreateDraft.slug webflowUpdateDraft.slug webflowCmsImageAssignment.slug', webflowSlug, 1, 256],
  ['webflowMetaValues.slug webflowMetaUpdate.slug', webflowSlug, null, 256],
  ['wordpressCreatePostInput.slug wordpressCreatePostRequest.slug wordpressUpdatePostInput.slug wordpressUpdatePostRequest.slug', wordpressSlug, 1, 200],
  ['wordpressUpdatePostInput.expectedRevision wordpressUpdatePostRequest.expectedRevision wordpressPostCreateDto.revision wordpressPostDetailDto.revision', checksum],
  ['queryTrackingWorkspaceVersion queryTrackingWorkspaceResponse.workspaceVersion queryTrackingPreviewRequest.expectedWorkspaceVersion queryTrackingPreviewResponse.workspaceVersion queryTrackingCommitRequest.expectedWorkspaceVersion queryTrackingCommitResponse.workspaceVersion', 'qtw_' + checksum],
  ['queryTrackingPreviewToken queryTrackingPreviewResponse.previewToken queryTrackingCommitRequest.previewToken', 'qtp_' + checksum],
  ['measurementDraftApplyGroupMembershipRequest.sourceChecksum measurementDraftApplyGroupMembershipRequest.previewChecksum measurementDraftPreviewGroupMembershipResponse.sourceChecksum measurementDraftPreviewGroupMembershipResponse.previewChecksum', checksum],
  ['measurementDraftDiscovery.inputChecksum measurementDraftPublishRequest.expectedCompiledChecksum measurementExecutionIdentity.checksum measurementPlanV2.compiledChecksum', checksum],
  ['adsActivateTreeRequest.manifestHash adsActivationManifestHash adsOperationDto.reconcileFingerprint adsReconcileFields.creativeFingerprint indexNowSubmitRequest.approvalDigest', checksum],
  ['gbpLocalPostAttempt.packageId gbpLocalPostCreate.packageId gbpReviewReplyAttempt.commentDigest gbpReviewReplyLookup.commentDigest', checksum],
  ['googleAdsRawSnapshotMetadataDto.payloadChecksum googleAdsRawSnapshotMetadataDto.rawPayloadSha256 gtmRawSnapshotMetadataDto.payloadChecksum gtmRawSnapshotMetadataDto.rawPayloadSha256', '[0-9A-Fa-f]{64}'],
]

// Derived execution nodes and historical competitor entries carry display
// identifiers, not editable plan keys.
const nonPlanKeys = new Set(['measurementExecutionNode', 'measurementV2ExecutionNode', 'measurementNamedShareOfVoiceEntry'])
const keys = new Set(['stableKey', 'targetKey', 'targetStableKey', 'marketKey', 'parentGroupKey', 'groupKey', 'competitorKey'])

function* fields() {
  yield* specifications
  for (const [name, schema] of Object.entries(contracts)) {
    if (!name.endsWith('Schema') || schema?.type !== 'object') continue
    const type = name.slice(0, -'Schema'.length)
    for (const field of Object.keys(schema.shape)) {
      const label = type + '.' + field
      if (/^(?:compiledMeasurement|measurement|queryTracking)/.test(type) && !nonPlanKeys.has(type) && keys.has(field)) {
        yield [label, ...stable]
      }
      if (type.startsWith('ads') && type.endsWith('Request') && field === 'operationKey') yield [label, '[A-Za-z0-9_.:-]+', 8, 128]
    }
  }
}

export function schemaLanguages() {
  const verified = new Set()
  let bindings = 0
  for (const [labels, grammar, min = null, max = null] of fields()) {
    for (const label of labels.split(' ')) {
      const [owner, key] = label.split('.')
      let schema = contracts[owner + 'Schema']
      if (key) schema = schema.shape[key]
      if (label === 'reportMonth' || label === 'calendarRecurrence.time') {
        assert.ok(schema.type === 'string' && !schema.def.coerce && schema.def.checks.length === 1, label)
        assert.ok(!schema.def.checks[0]._zod.def.when, label)
      }
      while (['nullable', 'optional', 'default'].includes(schema?.type)) schema = schema.unwrap()
      assert.equal(schema?.type, 'string', label)
      assert.equal(schema.minLength, min, label)
      assert.equal(schema.maxLength, max, label)
      // Check the value reaching the regex. Optionality, normalization and
      // cross-field refinements remain separate contracts.
      const filters = schema.def.checks.map(check => check._zod.def).filter(c => c.check === 'string_format')
      assert.ok(filters.length === 1 && filters[0].format === 'regex' && filters[0].pattern instanceof RegExp, label)
      const pattern = filters[0].pattern
      const cacheKey = JSON.stringify([pattern.source, pattern.flags, grammar])
      if (!verified.has(cacheKey)) {
        verifyLanguage(label, pattern, grammar)
        verified.add(cacheKey)
      }
      bindings++
    }
  }
  return { bindings, languages: verified.size }
}
