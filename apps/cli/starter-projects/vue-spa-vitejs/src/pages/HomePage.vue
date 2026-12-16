<script setup lang="ts">
import { ref } from 'vue'

const count = ref(0)
</script>

<template>
  <main>
    <h1>Vue on AWS</h1>
    <p>Edit <code>src/pages/HomePage.vue</code> and deploy to see the change.</p>
    <button @click="count++">Clicked {{ count }} times</button>
  </main>
</template>
