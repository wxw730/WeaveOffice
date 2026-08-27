<template>
  <main class="home-page">
    <section class="welcome-card">
      <p class="eyebrow">Open-source collaborative office suite</p>
      <h1>WeaveOffice</h1>
      <p class="summary">
        Univer 与 Yjs 已通过 WebSocket 房间连接；打开同一文档地址即可协同编辑。
      </p>
      <RouterLink class="primary-link" to="/collaborative-sheet/demo">
        打开协作表格演示
      </RouterLink>
    </section>
  </main>
</template>

<style scoped>
.home-page {
  display: grid;
  min-height: 100vh;
  place-items: center;
  padding: 2rem;
}

.welcome-card {
  width: min(100%, 46rem);
  padding: clamp(2rem, 6vw, 4rem);
  border: 1px solid #dbe5ef;
  border-radius: 1.5rem;
  background: #ffffff;
  box-shadow: 0 1.5rem 4rem rgb(34 66 99 / 12%);
}

.eyebrow {
  margin: 0 0 0.75rem;
  color: #17735b;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

h1 {
  margin: 0;
  font-size: clamp(2.25rem, 8vw, 4.5rem);
  line-height: 1;
  letter-spacing: -0.045em;
}

.summary {
  max-width: 34rem;
  margin: 1.5rem 0 0;
  color: #587087;
  font-size: 1.05rem;
  line-height: 1.7;
}

.primary-link {
  display: inline-flex;
  align-items: center;
  min-height: 2.75rem;
  margin-top: 2rem;
  padding: 0 1.2rem;
  border-radius: 0.75rem;
  color: #ffffff;
  background: #17735b;
  font-weight: 700;
  text-decoration: none;
}

.primary-link:hover {
  background: #0f5d48;
}
</style>
