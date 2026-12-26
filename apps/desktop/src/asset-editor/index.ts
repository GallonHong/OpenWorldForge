/**
 * Standalone Smart Asset Editor UI components (P1-17).
 *
 * Integration notes for Codex:
 * - Mount `<SmartAssetEditor />` inside a tab/panel or compose `PartTreePanel`,
 *   `BoxAnnotationForm`, and `InstanceInspector` individually with `AssetEditorSession`.
 * - Uses `@owf/ui` primitives and CSS tokens from `@owf/ui/styles.css`.
 */
export { PartTreePanel, type PartTreePanelProps } from './PartTreePanel';
export { BoxAnnotationForm, type BoxAnnotationFormProps } from './BoxAnnotationForm';
export { InstanceInspector, type InstanceInspectorProps } from './InstanceInspector';
export {
  SmartAssetEditor,
  createSmartBridgeEditorDemo,
  type SmartAssetEditorProps,
} from './SmartAssetEditor';
