<script setup lang="ts">
const paths = {
  team: 'M9 13a4.5 4.5 0 1 0 0-9 4.5 4.5 0 1 0 0 9M1.5 21v-2a5 5 0 0 1 5-4h5a5 5 0 0 1 5 4v2M16 4q7 4 0 9M18 15q5 1 4.5 6',
  enemy: 'M12 3a9 9 0 1 0 .01 0M12 1V6M12 18V23M1 12H6M18 12H23M12 10a2 2 0 1 0 .01 0',
  flow: 'M5 3a3 3 0 1 0 .01 0M19 15a3 3 0 1 0 .01 0M8 6H17Q22 6 22 9Q22 12 17 12H7Q2 12 2 15Q2 18 7 18H16',
  stat: 'M3 3V21H22M8 16V11M13 16V6M18 16V9',
  gear: 'M3 5H6M10 5H21M3 12H14M18 12H21M3 19H8M12 19H21M6 3H10V7H6ZM14 10H18V14H14ZM8 17H12V21H8Z',
  book: 'M12 6Q7 3 2 5V20Q7 18 12 21Q17 18 22 20V5Q17 3 12 6V21',
  history: 'M3 11A9 9 0 1 1 5 18M3 4V11H9M12 7V12L16 14',
  list: 'M8 6H21M8 12H21M8 18H21M3 6H4M3 12H4M3 18H4',
  pie: 'M11 2A10 10 0 1 0 22 13H11ZM15 2V9H22A9 9 0 0 0 15 2Z',
  go: 'M9 5L16 12L9 19',
  back: 'M19 12H4M11 5L4 12L11 19',
  plus: 'M5 12H19M12 5V19',
  folder: 'M2 5Q2 3 4 3H10L13 6H20Q22 6 22 8V18Q22 20 20 20H4Q2 20 2 18ZM2 10H22',
  upRight: 'M4 19L19 4M6 4H19V17',
  grid: 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
  swap: 'M3 7H20L15 2M21 17H4L9 22',
  expand: 'M3 9V3H9M15 3H21V9M21 15V21H15M9 21H3V15',
  restore: 'M3 9H9V3M15 3V9H21M21 15H15V21M9 21V15H3',
  x: 'M6 6L18 18M18 6L6 18',
  down: 'M6 9L12 15L18 9',
  pulse: 'M2 13H6L10 4L14 20L17 11L19 13H22',
  empty: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M5.5 5.5l13 13',
  star: 'M12 2l3 6.5 7 .9-5.2 5 1.4 7L12 18l-6.2 3.4 1.4-7L2 9.4l7-.9Z',
  check: 'M4 12l5 5L20 6',
  buff: 'M4 12L12 5L20 12M4 19L12 12L20 19',
  lock: 'M5 10H19V21H5ZM8 10V7A4 4 0 0 1 16 7V10M12 14V17',
}

defineProps<{ name: keyof typeof paths; size?: number }>()
</script>

<template>
  <svg :width="size ?? 18" :height="size ?? 18" viewBox="0 0 24 24" aria-hidden="true"
    fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">
    <path :d="paths[name]" />
  </svg>
</template>
