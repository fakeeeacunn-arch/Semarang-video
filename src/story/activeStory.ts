import { SEMARANG_STORY } from './semarangStory';
import { StoryPack } from './types';

/**
 * Single switchboard for the active story.
 * Swap this constant to any other StoryPack to reuse the exact locked animation,
 * Joni mascot, voice, subtitle choreography, and MP4 export template.
 */
export const ACTIVE_STORY: StoryPack = SEMARANG_STORY;

export const DISTRICTS = ACTIVE_STORY.districts;
export const ERAS = ACTIVE_STORY.eras;
