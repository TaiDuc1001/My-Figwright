<script setup lang="ts">
defineProps<{ version: string; totalCalls: number; failedCalls: number }>();
</script>

<template>
  <footer
    aria-label="Plugin status summary"
    class="flex shrink-0 flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 border-t border-line px-3 py-1.5 text-meta text-dim"
  >
    <div class="flex min-w-0 items-center gap-1.5">
      <span class="truncate font-medium text-fg">My Figwright</span>
      <span aria-hidden="true" class="opacity-50">·</span>
      <span class="shrink-0 tabular-nums">v{{ version }}</span>
      <span aria-hidden="true" class="opacity-50">·</span>
      <span class="shrink-0 tabular-nums">{{ totalCalls }} calls</span>
      <template v-if="failedCalls > 0">
        <span aria-hidden="true" class="opacity-50">·</span>
        <span class="shrink-0 text-danger tabular-nums">{{ failedCalls }} failed</span>
      </template>
    </div>
    <span class="shrink-0 text-faint" title="Fork of Figwright (MIT License)">
      MIT · Figwright fork
    </span>
  </footer>
</template>
