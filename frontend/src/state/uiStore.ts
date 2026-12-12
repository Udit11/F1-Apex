import { create } from "zustand";
import type { HeatMetric, PageId, PaletteMode } from "../types";

interface UiState {
  page: PageId;
  selectedSection: string | null;
  selectedSections: string[];
  selectedDrivers: string[];
  pinnedSession: boolean;
  evidenceOpen: boolean;
  railExpanded: boolean;
  palette: PaletteMode;
  heatMetric: HeatMetric;
  selectedAiModel: string | null;
  setPage: (page: PageId) => void;
  setSelectedSection: (section: string | null) => void;
  setSelectedSections: (sections: string[]) => void;
  setSelectedDrivers: (drivers: string[]) => void;
  setPinnedSession: (pinned: boolean) => void;
  setEvidenceOpen: (open: boolean) => void;
  setRailExpanded: (expanded: boolean) => void;
  setPalette: (palette: PaletteMode) => void;
  setHeatMetric: (metric: HeatMetric) => void;
  setSelectedAiModel: (model: string | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  page: "overview",
  selectedSection: null,
  selectedSections: [],
  selectedDrivers: [],
  pinnedSession: false,
  evidenceOpen: true,
  railExpanded: false,
  palette: "standard",
  heatMetric: "time",
  selectedAiModel: null,
  setPage: (page) => set({ page }),
  setSelectedSection: (selectedSection) => set({ selectedSection }),
  setSelectedSections: (selectedSections) => set({ selectedSections }),
  setSelectedDrivers: (selectedDrivers) => set({ selectedDrivers }),
  setPinnedSession: (pinnedSession) => set({ pinnedSession }),
  setEvidenceOpen: (evidenceOpen) => set({ evidenceOpen }),
  setRailExpanded: (railExpanded) => set({ railExpanded }),
  setPalette: (palette) => set({ palette }),
  setHeatMetric: (heatMetric) => set({ heatMetric }),
  setSelectedAiModel: (selectedAiModel) => set({ selectedAiModel }),
}));
