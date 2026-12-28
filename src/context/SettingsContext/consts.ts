/**
 * The settings tunables live with the store (src/lib/settingsStore); these
 * re-exports keep the context module the one import consumers need.
 */
export {
  CONFIDENCE_LEVELS,
  DEFAULT_SETTINGS,
  DEVELOPER_OPTIONS_OFF,
  RECORDING_MAX_VIDEOS_OPTIONS,
  RECORDING_MINUTES_OPTIONS,
  SETTINGS_VERSION,
  STORAGE_KEY,
} from "@/lib/settingsStore";
