<script setup lang="ts">
import type { AuthoringBudgetResult } from '../services/authoring-budget';
defineProps<{ budget: AuthoringBudgetResult; reason?: string }>();
</script>
<template>
  <div class="budget-controls">
    <span>总Token预览: <b :class="{ warn: budget.contentUsed > 5000, over: budget.contentUsed > budget.limit }">{{ budget.contentUsed }}</b>/{{ budget.limit }}</span>
    <small v-if="reason" role="status">{{ reason }}</small>
  </div>
</template>
<style scoped>
.budget-controls { flex: 1; min-width: 0; color: var(--muted); font-size: var(--text-13); }
.budget-controls { --warn-text: hsl(40 calc(var(--saturation) * 1.84) 28%); }
:global(:root[data-theme=dark]) .budget-controls { --warn-text: hsl(40 calc(var(--saturation) * 1.84) 60%); }
.budget-controls b { color: var(--ink); font-weight: 500; }
.budget-controls .warn { color: var(--warn-text); }
.budget-controls .over, .budget-controls small { color: var(--danger-text); }
.budget-controls small { display: block; font-size: var(--text-12); line-height: 1.25; }
</style>
