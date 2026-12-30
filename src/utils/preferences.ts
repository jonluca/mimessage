export interface Preferences {
  aiPersonaInstructions: string;
  openAiKey: string | null;
  relation: string;
  useSemanticSearch: boolean;
}

export type PreferencePatch = Partial<Preferences>;
