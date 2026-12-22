import type { BundledSkill } from '../../models/bundled-skills';
import achart from './achart/SKILL.md';

/** Skills every vault has without adding them; installed by `installBundledSkills`. */
export const BUNDLED_SKILLS: readonly BundledSkill[] = [{ name: 'achart', content: achart }];
