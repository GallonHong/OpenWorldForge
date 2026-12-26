import { invoke } from '@tauri-apps/api/core';
export { Channel } from '@tauri-apps/api/core';
type Command =
  | 'start_recognition'
  | 'save_mask_trace'
  | 'review_benchmark'
  | 'review_candidates'
  | 'recognition_advice'
  | 'end_recognition'
  | 'extraction_mcp_open'
  | 'extraction_mcp_close'
  | 'extraction_mcp_reply';
export const extractionRequest = <T = void>(command: Command, args: Record<string, unknown>) =>
  invoke<T>(command, args);
