"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { Subtask } from "@/lib/dashboard-data";
import { categoryDot, quote } from "@/lib/utils";
import { moveTaskToProjectAction } from "./server-actions";
import { offerUndo, showToast } from "./toasts";
import { changeIdOf } from "./use-task-row-actions";

/** What a project or trip says about itself to a task that is dropped on it. */
export type DropTarget = { pageId: string; title: string };

export function TaskDragProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [activeTask, setActiveTask] = useState<Subtask | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const move = async (task: Subtask, target: DropTarget) => {
    const id = changeIdOf(task);
    const { notionPageId, todoistTaskId, source, projectId } = task;
    // The task stays where it is until this is saved, which takes a second or two.
    showToast({
      id,
      message: `Moving ${quote(task.title)} to ${quote(target.title)}…`,
      durationMs: null,
    });
    const result = await moveTaskToProjectAction({
      notionPageId,
      todoistTaskId,
      source,
      currentParentPageId: projectId,
      targetParentPageId: target.pageId,
    });
    if (!result.ok) {
      showToast({
        id,
        tone: "error",
        message: `Couldn't move ${quote(task.title)}. ${result.error}`,
      });
      return;
    }
    const message = `Moved ${quote(task.title)} to ${quote(target.title)}.`;
    if (projectId) {
      offerUndo({
        id,
        message,
        undo: () =>
          moveTaskToProjectAction({
            notionPageId,
            todoistTaskId,
            source,
            currentParentPageId: target.pageId,
            targetParentPageId: projectId,
          }),
        onUndone: () => router.refresh(),
      });
    } else {
      showToast({ id, tone: "success", message });
    }
    router.refresh();
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveTask((event.active.data.current?.task as Subtask | undefined) ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const task = event.active.data.current?.task as Subtask | undefined;
    const target = event.over?.data.current as DropTarget | undefined;
    setActiveTask(null);
    if (task && target && task.projectId !== target.pageId) void move(task, target);
  };

  return (
    <DndContext
      // Without an explicit id, dnd-kit derives its `aria-describedby` ids from
      // a module-level counter. The counter advances at a different rate on the
      // server than in a freshly loaded client, so restoring a saved view
      // (which mounts a different set of droppables during hydration) produced
      // a `DndDescribedBy-N` hydration mismatch on every drag handle.
      id="dashboard-tasks"
      sensors={sensors}
      // By default it goes where most of the card is, which hangs below the pointer.
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveTask(null)}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {activeTask ? <TaskDragPreview task={activeTask} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function TaskDragPreview({ task }: { task: Subtask }) {
  return (
    <div className="pointer-events-none flex max-w-[320px] items-center gap-2 rounded-lg border border-border-strong bg-bg-elevated px-3 py-2 text-[13.5px] text-fg">
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: categoryDot(task.categoryTitle) }}
      />
      <span className="truncate">{task.title}</span>
    </div>
  );
}
