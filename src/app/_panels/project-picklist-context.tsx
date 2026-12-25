"use client";

import { createContext, useContext } from "react";

export type NotionProjectOption = { id: string; title: string };

const ProjectPicklistContext = createContext<NotionProjectOption[]>([]);

export const ProjectPicklistProvider = ProjectPicklistContext.Provider;

/** The open Notion projects a task can be filed under. */
export function useProjectPicklist(): NotionProjectOption[] {
  return useContext(ProjectPicklistContext);
}
