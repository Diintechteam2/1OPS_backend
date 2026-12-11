const app = require('./app');
const connectDB = require('./src/config/db');
const { startScheduler } = require('./src/utils/scheduler');

const PORT = process.env.PORT || 5000;

// Prevent transient async errors from crashing the server process
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason instanceof Error ? reason.message : reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err.message);
});

// Establish database connection prior to listening
connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`Server successfully started on port ${PORT}`);
    startScheduler();
  });
}).catch((error) => {
  console.error('Failed to boot application due to database error:', error.message);
  process.exit(1);
});
