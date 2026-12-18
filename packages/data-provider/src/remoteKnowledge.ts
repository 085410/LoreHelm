import { z } from 'zod';

export const ontologySourceIdsSchema = z
  .array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/))
  .max(8)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate ontology source');

export interface RemoteKnowledgeSource {
  id: string;
  name: string;
  knowledgeBaseId: string;
  serviceIdentifier: string;
  originUrl: string;
  wikiUrl: string;
  graphUrl: string;
  status: 'ready' | 'not-configured' | 'unavailable';
  description?: string;
  documentCount?: number;
  wikiPageCount?: number;
  wikiEnabled?: boolean;
  graphEnabled?: boolean;
  updatedAt?: string;
  capabilities?: {
    wiki?: boolean;
    wikiGraph?: boolean;
    entityGraph?: boolean;
    vector?: boolean;
    keyword?: boolean;
  };
}

export interface RemoteKnowledgeConnection {
  workspace?: { id: number; name: string; originUrl?: string; autoDiscover?: boolean };
  revision: number;
  sources: RemoteKnowledgeManagedSource[];
}

export interface OntologyGrant {
  type: 'user' | 'group' | 'role';
  id: string;
  level: 'browse' | 'enhance';
  name?: string;
}

export interface RemoteKnowledgeManagedSource {
  id: string;
  name: string;
  knowledgeBaseId: string;
  originUrl: string;
  credentialConfigured: boolean;
  managed: boolean;
  enabled: boolean;
  workspaceDiscovered?: boolean;
  grants?: OntologyGrant[];
}

export interface RemoteKnowledgeCandidate {
  id: string;
  name: string;
  wikiEnabled: boolean;
}

export type RemoteWikiPageType =
  | 'summary'
  | 'entity'
  | 'concept'
  | 'index'
  | 'synthesis'
  | 'comparison';

export interface RemoteWikiPage {
  id: string;
  knowledge_base_id: string;
  slug: string;
  title: string;
  page_type: RemoteWikiPageType;
  status: string;
  content: string;
  summary: string;
  aliases: string[];
  parent_slug?: string;
  folder_id?: string;
  category_path?: string[];
  wiki_path?: string;
  depth?: number;
  sort_order?: number;
  source_refs: string[];
  chunk_refs?: string[];
  in_links: string[];
  in_link_titles?: Record<string, string>;
  out_links: string[];
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RemoteWikiPageList {
  pages: RemoteWikiPage[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface RemoteWikiFolder {
  id: string;
  knowledge_base_id: string;
  parent_id: string;
  name: string;
  path: string;
  depth: number;
  sort_order: number;
  page_count: number;
  has_children: boolean;
}

export interface RemoteWikiFolderList {
  parent_id: string;
  folders: RemoteWikiFolder[];
}

export interface RemoteWikiIndexEntry {
  slug: string;
  title: string;
  summary: string;
  parent_slug?: string;
  category_path?: string[];
  wiki_path?: string;
  depth?: number;
  sort_order?: number;
}

export interface RemoteWikiIndex {
  intro: string;
  version: number;
  groups: {
    type: RemoteWikiPageType;
    total: number;
    items: RemoteWikiIndexEntry[];
    next_cursor?: string;
  }[];
}

export interface RemoteWikiGraphNode {
  slug: string;
  title: string;
  page_type: RemoteWikiPageType;
  link_count: number;
  familiar?: boolean;
}

export interface RemoteWikiGraph {
  nodes: RemoteWikiGraphNode[];
  edges: { source: string; target: string }[];
  meta: {
    mode: 'overview' | 'ego';
    total: number;
    returned: number;
    truncated: boolean;
    center?: string;
    depth?: number;
    familiar_count?: number;
  };
}

export interface RemoteWikiStats {
  total_pages: number;
  pages_by_type: Record<string, number>;
  total_links: number;
  orphan_count: number;
  recent_updates: RemoteWikiPage[];
  pending_tasks: number;
  pending_issues: number;
  is_active: boolean;
}

export interface RemoteWikiSearch {
  pages: RemoteWikiPage[];
}

export interface RemoteKnowledgeDocument {
  id: string;
  knowledge_base_id: string;
  title: string;
  file_name: string;
  file_type: string;
  file_size: number;
  created_at?: string;
  updated_at?: string;
}

export interface RemoteWikiPageQuery {
  page?: number;
  page_size?: number;
  page_type?: string;
  folder_id?: string;
  query?: string;
  sort_by?: 'title' | 'updated_at' | 'created_at' | 'wiki_path' | 'sort_order';
  sort_order?: 'asc' | 'desc';
}

export interface RemoteWikiGraphQuery {
  mode?: 'overview' | 'ego';
  center?: string;
  depth?: number;
  types?: string;
  limit?: number;
}
