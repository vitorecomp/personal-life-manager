// Dashboard / Room Monitor (`/dashboard[/<slug>]`, `/monitor`): public surface of the feature.
export { DashboardPage, type DashboardPageProps } from './DashboardPage';
export { RoomMonitorView, type RoomMonitorViewProps } from './components/RoomMonitorView';
export {
  WidgetRenderer,
  type LiveMonitorTelemetry,
  type WidgetRendererProps,
} from './components/WidgetRenderer';
export type * from './api';
