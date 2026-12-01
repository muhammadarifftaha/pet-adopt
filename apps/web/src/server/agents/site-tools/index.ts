// Every tool the site itself offers to AI assistants. Adding one is adding it here; the gateway lists
// and runs whatever is in this list and nothing else, and `check:backend` compares the whole list
// with a snapshot, so a new tool is a deliberate, reviewed change.
import type { AnyTool } from '../tool'
import { listBlocks } from './blocks'
import { getMediaTool, listMediaTool } from './media'
import { createPageTool, getPageTool, listPagesTool, savePageDraftTool, savePageSettingsTool } from './pages'
import { createPetDraft, getPet, listPets, updatePetDraft } from './pets'
import { addPetTimelineDraft, listPetTimeline, updatePetTimelineDraft } from './timeline'

export const SITE_TOOLS: readonly AnyTool[] = [
  listPets,
  getPet,
  createPetDraft,
  updatePetDraft,
  listPetTimeline,
  addPetTimelineDraft,
  updatePetTimelineDraft,
  listPagesTool,
  getPageTool,
  createPageTool,
  savePageDraftTool,
  savePageSettingsTool,
  listBlocks,
  listMediaTool,
  getMediaTool,
]
