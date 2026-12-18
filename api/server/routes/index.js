const accessPermissions = require('./accessPermissions');
const assistants = require('./assistants');
const categories = require('./categories');
const adminAuth = require('./admin/auth');
const adminConfig = require('./admin/config');
const adminGrants = require('./admin/grants');
const adminGroups = require('./admin/groups');
const adminRoleLabels = require('./admin/labels');
const adminRoles = require('./admin/roles');
const adminSkills = require('./admin/skills');
const adminUsers = require('./admin/users');
const adminMCPPermissions = require('./admin/mcpPermissions');
const adminAuditLog = require('./admin/audit');
const adminTenants = require('./admin/tenants');
const adminMCPProducts = require('./admin/mcpProducts');
const adminAgentProducts = require('./admin/agentProducts');
const adminKnowledgeCatalog = require('./admin/knowledgeCatalog');
const adminAgentInventory = require('./admin/agentInventory');
const adminMCPNetworkPolicies = require('./admin/mcpNetworkPolicies');
const businessSkills = require('./businessSkills');
const modelServices = require('./modelServices');
const endpoints = require('./endpoints');
const staticRoute = require('./static');
const messages = require('./messages');
const memories = require('./memories');
const presets = require('./presets');
const projects = require('./projects');
const embeddingProfiles = require('./embeddingProfiles');
const knowledgeBases = require('./knowledgeBases');
const internalRag = require('./internalRag');
const prompts = require('./prompts');
const skills = require('./skills');
const balance = require('./balance');
const actions = require('./actions');
const apiKeys = require('./apiKeys');
const banner = require('./banner');
const search = require('./search');
const models = require('./models');
const convos = require('./convos');
const config = require('./config');
const agents = require('./agents');
const roles = require('./roles');
const oauth = require('./oauth');
const files = require('./files');
const tags = require('./tags');
const auth = require('./auth');
const keys = require('./keys');
const user = require('./user');
const tenant = require('./tenant');
const mcp = require('./mcp');
const cloud = require('./cloud');
const rum = require('./rum');

const plugins = require('./plugins');
const integrations = require('~/server/services/Integration').router;
const workflows = require('~/server/services/Workflow').router;
const remoteKnowledge = require('./remoteKnowledge');

module.exports = {
  remoteKnowledge,
  plugins,
  workflows,
  integrations,
  rum,
  mcp,
  cloud,
  auth,
  adminAuth,
  adminConfig,
  adminGrants,
  adminGroups,
  adminRoleLabels,
  adminRoles,
  adminSkills,
  adminUsers,
  adminMCPPermissions,
  adminAuditLog,
  adminTenants,
  adminMCPProducts,
  adminAgentProducts,
  adminKnowledgeCatalog,
  adminAgentInventory,
  adminMCPNetworkPolicies,
  businessSkills,
  modelServices,
  keys,
  apiKeys,
  user,
  tenant,
  tags,
  roles,
  oauth,
  files,
  banner,
  agents,
  convos,
  search,
  config,
  models,
  prompts,
  projects,
  embeddingProfiles,
  knowledgeBases,
  internalRag,
  skills,
  actions,
  presets,
  balance,
  messages,
  memories,
  endpoints,
  assistants,
  categories,
  staticRoute,
  accessPermissions,
};
