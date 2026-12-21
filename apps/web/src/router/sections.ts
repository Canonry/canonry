import { lazyRouteComponent } from '@tanstack/react-router'
import type { ProjectPageTab } from '../pages/ProjectPage.js'

// Setup shares one URL across the entry form, the project tracker and the legacy wizard.
export const SetupPage = lazyRouteComponent(() => import('../pages/SetupPage.js'), 'SetupPage')
export const ProjectSetupTracker = lazyRouteComponent(() => import('../pages/ProjectSetupTracker.js'), 'ProjectSetupTracker')

export const VisibilityOverview = lazyRouteComponent(() => import('../components/project/VisibilityTrendSection.js'), 'VisibilityOverview')
export const VisibilityTrendSection = lazyRouteComponent(() => import('../components/project/VisibilityTrendSection.js'), 'VisibilityTrendSection')
export const AdvancedMeasurementLanding = lazyRouteComponent(() => import('../components/project/advanced-measurement/AdvancedMeasurementLanding.js'), 'AdvancedMeasurementLanding')
export const MentionShare = lazyRouteComponent(() => import('../components/project/MentionShare.js'), 'MentionShare')
export const CompetitorLandscape = lazyRouteComponent(() => import('../components/project/CompetitorLandscape.js'), 'CompetitorLandscape')
export const CompetitorsPage = lazyRouteComponent(() => import('../pages/CompetitorsPage.js'), 'CompetitorsPage')
export const SentimentScopeProvider = lazyRouteComponent(() => import('../components/project/SentimentSection.js'), 'SentimentScopeProvider')
export const EvidenceTable = lazyRouteComponent(() => import('../components/project/EvidenceTable.js'), 'EvidenceTable')
export const QueryEvidenceSummary = lazyRouteComponent(() => import('../components/project/EvidenceTable.js'), 'QueryEvidenceSummary')
export const CitationVisibilitySection = lazyRouteComponent(() => import('../components/project/CitationVisibilitySection.js'), 'CitationVisibilitySection')
export const TopicVisibilitySection = lazyRouteComponent(() => import('../components/project/TopicVisibilitySection.js'), 'TopicVisibilitySection')
export const PastSweeps = lazyRouteComponent(() => import('../components/project/PastSweeps.js'), 'PastSweeps')
export const AdvancedMeasurementSection = lazyRouteComponent(() => import('../components/project/advanced-measurement/AdvancedMeasurementSection.js'), 'AdvancedMeasurementSection')
export const GscSection = lazyRouteComponent(() => import('../components/project/GscSection.js'), 'GscSection')
export const BingSection = lazyRouteComponent(() => import('../components/project/BingSection.js'), 'BingSection')
export const SeoDataSection = lazyRouteComponent(() => import('../components/project/SeoDataSection.js'), 'SeoDataSection')
export const JourneysSection = lazyRouteComponent(() => import('../components/project/JourneysSection.js'), 'JourneysSection')
export const GoogleAdsPerformanceSection = lazyRouteComponent(() => import('../components/project/GoogleAdsPerformanceSection.js'), 'GoogleAdsPerformanceSection')
export const ConversionIntegrityWorkspace = lazyRouteComponent(() => import('../components/project/ConversionIntegrityWorkspace.js'), 'ConversionIntegrityWorkspace')
export const ConversionsSection = lazyRouteComponent(() => import('../components/project/ConversionsSection.js'), 'ConversionsSection')
export const GbpSection = lazyRouteComponent(() => import('../components/project/GbpSection.js'), 'GbpSection')
export const QueriesSection = lazyRouteComponent(() => import('../components/project/DiscoverySection.js'), 'QueriesSection')
export const EmbedQueriesSection = lazyRouteComponent(() => import('../components/project/EmbedQueriesSection.js'), 'EmbedQueriesSection')
export const ActivitySection = lazyRouteComponent(() => import('../components/project/ActivitySection.js'), 'ActivitySection')
export const ServerTrafficSection = lazyRouteComponent(() => import('../components/project/ServerTrafficSection.js'), 'ServerTrafficSection')
export const ServerTrafficReport = lazyRouteComponent(() => import('../components/project/ServerTrafficReport.js'), 'ServerTrafficReport')
export const BacklinksSection = lazyRouteComponent(() => import('../components/project/BacklinksSection.js'), 'BacklinksSection')
export const SiteHealthSection = lazyRouteComponent(() => import('../components/project/SiteHealthSection.js'), 'SiteHealthSection')
export const ProjectHistorySection = lazyRouteComponent(() => import('../components/project/ProjectHistorySection.js'), 'ProjectHistorySection')
export const ProjectSettingsSection = lazyRouteComponent(() => import('../components/project/ProjectSettingsSection.js'), 'ProjectSettingsSection')
export const ProjectEngineSettingsSection = lazyRouteComponent(() => import('../components/project/ProjectEngineSettingsSection.js'), 'ProjectEngineSettingsSection')
export const SiteHealthScanSettingsSection = lazyRouteComponent(() => import('../components/project/ProjectEngineSettingsSection.js'), 'SiteHealthScanSettingsSection')
export const ScheduleSection = lazyRouteComponent(() => import('../components/project/ScheduleSection.js'), 'ScheduleSection')
export const NotificationsSection = lazyRouteComponent(() => import('../components/project/NotificationsSection.js'), 'NotificationsSection')
export const ProjectSettingsTabs = lazyRouteComponent(() => import('../components/project/ProjectSettingsTabs.js'), 'ProjectSettingsTabs')

// The router can fetch the selected tab alongside ProjectPage, before React
// renders the shared project context and navigation.
export const projectSections = {
  overview: [
    VisibilityOverview, VisibilityTrendSection, AdvancedMeasurementLanding,
    MentionShare, CompetitorLandscape, SentimentScopeProvider,
    EvidenceTable, QueryEvidenceSummary, CitationVisibilitySection,
    TopicVisibilitySection, PastSweeps,
  ],
  portfolio: [AdvancedMeasurementSection],
  'search-console': [GscSection, BingSection],
  'seo-data': [SeoDataSection],
  journeys: [JourneysSection],
  conversions: [ConversionsSection],
  local: [GbpSection],
  queries: [QueriesSection],
  discovery: [QueriesSection],
  'client-queries': [EmbedQueriesSection],
  activity: [ActivitySection],
  traffic: [ServerTrafficReport],
  competitors: [CompetitorsPage],
  backlinks: [BacklinksSection],
  'agent-readiness': [SiteHealthSection],
  history: [ProjectHistorySection],
  settings: [ProjectSettingsTabs],
} satisfies Record<ProjectPageTab, { preload?: () => Promise<void> | undefined }[]>
