import path from "node:path";
import { z } from "zod";
import { escapeXml } from "../shared/text.js";
import { defineTool } from "./types.js";

export const skillTool = defineTool({
  name: "skill",
  description:
    "Load a skill's instructions by name. Skills are listed in the available skills catalog; this returns the skill's full instructions plus the directory where its supporting files live.",
  schema: z.object({
    name: z.string().min(1).describe("Name of the skill to load, exactly as listed in the catalog"),
  }),
  concurrencySafe: true,
  execute: async (input, ctx) => {
    if (!ctx.config.skills.enabled) {
      return { output: "Skills are disabled in this configuration.", isError: true };
    }
    const skill = ctx.services.skills.get(input.name);
    if (!skill) {
      const available = ctx.services.skills.list().map((entry) => entry.name);
      const hint = available.length > 0 ? ` Available skills: ${available.join(", ")}.` : " No skills are installed.";
      return { output: `Skill "${input.name}" not found.${hint}`, isError: true };
    }
    ctx.session.append("skill/loaded", { name: skill.name, path: skill.path });
    const directory = path.dirname(skill.path);
    return {
      output: [
        `<skill_content name="${escapeXml(skill.name)}">`,
        "<skill_instructions>",
        skill.content,
        "</skill_instructions>",
        "</skill_content>",
        "",
        `Skill resources live in: ${directory}`,
      ].join("\n"),
      meta: { name: skill.name, path: skill.path },
    };
  },
});
