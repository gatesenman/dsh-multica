/**
 * The `team_agents` storage domain: agent definitions, squads, and skills.
 * @module @deepseek-ai/dsh-team-agents/src/spec
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { AgentDefinition, Skill, Squad } from '@deepseek-ai/dsh-team-contracts'
import type { AgentId, SkillId, SquadId } from '@deepseek-ai/dsh-team-contracts'

export const teamAgentsDomain = defineDomain({
  name: 'team_agents',
  version: 1,
  tables: {
    agents: domainTable<AgentId, AgentDefinition>(AgentDefinition),
    squads: domainTable<SquadId, Squad>(Squad),
    skills: domainTable<SkillId, Skill>(Skill),
  },
})
