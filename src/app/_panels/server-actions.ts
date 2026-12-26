"use client";

import * as actions from "../actions";
import { reachable } from "./reachable";

/**
 * The server actions as the panels use them. Import them from here, never from
 * `../actions`: see `reachable` for what happens to the page otherwise.
 */
export const createProjectAction = reachable(actions.createProjectAction);
export const createProjectSubtaskAction = reachable(actions.createProjectSubtaskAction);
export const createTripAction = reachable(actions.createTripAction);
export const deleteTripAction = reachable(actions.deleteTripAction);
export const moveTaskToProjectAction = reachable(actions.moveTaskToProjectAction);
export const pushNotionTaskToTodoistAction = reachable(actions.pushNotionTaskToTodoistAction);
export const quickAddAction = reachable(actions.quickAddAction);
export const reconcileSyncAction = reachable(actions.reconcileSyncAction);
export const setProjectFocusAction = reachable(actions.setProjectFocusAction);
export const setProjectKeyNextStepAction = reachable(actions.setProjectKeyNextStepAction);
export const setProjectStatusAction = reachable(actions.setProjectStatusAction);
export const setProjectTitleAction = reachable(actions.setProjectTitleAction);
export const setTodoistTaskDueAction = reachable(actions.setTodoistTaskDueAction);
export const setTripDatesAction = reachable(actions.setTripDatesAction);
export const toggleTaskDoneAction = reachable(actions.toggleTaskDoneAction);
export const updateTaskAction = reachable(actions.updateTaskAction);
