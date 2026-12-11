import kafka from './src/config/kafka.js';

(async () => {
  console.log("BROKER:", process.env.KAFKA_BROKER);
  console.log("Kafka object:", kafka);

  const admin = kafka.admin();
  await admin.connect();
  console.log(await admin.listTopics());
  await admin.disconnect();
})();
