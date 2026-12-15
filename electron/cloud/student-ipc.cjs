'use strict';
const { CloudError, toPublicError } = require('./errors.cjs');
const { ENROLLMENT_CLOUD_CHANNELS, registerCloudEnrollmentHandlers } = require('./enrollment/ipc.cjs');
const { createLearningStore } = require('./learning/queue.cjs');
const { LEARNING_CLOUD_CHANNELS, registerCloudLearningHandlers } = require('./learning/ipc.cjs');

function registerStudentCloudHandlers(ipc, { services, userData, learning, log, onEnrollmentEvent, onLearningEvent }) {
  const { api, auth, status } = services;
  if (!api) {
    const unavailable = () => ({ ok: false, error: toPublicError(new CloudError('not_configured')) });
    for (const channel of [...ENROLLMENT_CLOUD_CHANNELS, ...LEARNING_CLOUD_CHANNELS]) {
      ipc.handle(channel, unavailable);
    }
    return { cloudEnrollment: null, cloudLearning: null };
  }

  const options = { api, auth, status, userData, learning, log };
  const cloudEnrollment = registerCloudEnrollmentHandlers(ipc, { ...options, onEvent: onEnrollmentEvent,
    resetLocalProgress: ({ accountId, enrollmentId }) => createLearningStore({ userData }).resetEnrollmentState(accountId, enrollmentId) });
  const cloudLearning = registerCloudLearningHandlers(ipc, {
    ...options, enrollmentService: cloudEnrollment.service, onEvent: onLearningEvent
  });
  status.addQueueProvider?.('learning', () => cloudLearning.service.getQueueSummary());
  return { cloudEnrollment, cloudLearning };
}

module.exports = { registerStudentCloudHandlers };
