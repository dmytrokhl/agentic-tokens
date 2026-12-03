// Use actual customer values and verification evidence in these request bodies.
// These functions do not make requests or generate verification evidence.

const envelope = (type, attributes) => ({ data: { type, attributes } });

export function enrollment({ consumerEmail, consumerId, deviceId }) {
  return envelope("agentic_tokens", {
    consumer_email: consumerEmail,
    consumer_id: consumerId,
    device_id: deviceId,
  });
}

export function completeEnrollment({ consumerEmail, consumerId }) {
  return envelope("agentic_enrollments", {
    consumer_email: consumerEmail,
    consumer_id: consumerId,
  });
}

export function chooseOtp(clientRefId) {
  return envelope("otp_methods", { client_ref_id: clientRefId });
}

export function submitOtp({ otp, clientRefId, consumerEmail, sessionContext, browserData }) {
  return envelope("otp_submissions", {
    otp,
    client_ref_id: clientRefId,
    consumer_email: consumerEmail,
    session_context: sessionContext,
    browser_data: browserData,
  });
}

export function deviceAttestation({ browserData, sessionContext, clientRefId, consumerEmail, ...options }) {
  return envelope("device_attestations", {
    browserData,
    sessionContext,
    client_ref_id: clientRefId,
    consumer_email: consumerEmail,
    ...options,
  });
}

export function visaIntent({ consumerId, consumerPrompt, mandates, assuranceData }) {
  return envelope("intents", {
    consumer_id: consumerId,
    consumer_prompt: consumerPrompt,
    mandates,
    ...(assuranceData === undefined ? {} : { assurance_data: assuranceData }),
  });
}

export function visaCredential(transactionData) {
  return envelope("cryptograms", { transaction_data: transactionData });
}

export function visaConfirmation({ status, timestamp, transactionType, amount, currency }) {
  return envelope("confirmations", {
    confirmation_data: [{
      payment_confirmation_data: {
        transaction_status: status,
        transaction_timestamp: timestamp,
        transaction_type: transactionType,
        transaction_amount: { transaction_amount: amount, transaction_currency_code: currency },
      },
    }],
  });
}

export function visaCancel(assuranceData) {
  return envelope("intents", assuranceData === undefined ? {} : { assurance_data: assuranceData });
}

export function europeCredential({
  agent, consumerId, consumer, mandates, transaction, assuranceData,
  encryptedInstruction, agentSignature, dynamicDataType = "DAVV", purchaseType = "PURCHASE_HITL",
}) {
  return envelope("cryptograms", {
    agent,
    consumer_id: consumerId,
    consumer,
    purchase_type: purchaseType,
    mandates,
    transaction,
    dynamic_data_type: dynamicDataType,
    ...(assuranceData === undefined ? {} : { assurance_data: assuranceData }),
    ...(encryptedInstruction === undefined ? {} : { encrypted_instruction: encryptedInstruction }),
    ...(agentSignature === undefined ? {} : { agent_signature: agentSignature }),
  });
}

export function europeFurtherCredential({
  agent, mandates, transaction, encryptedInstruction, agentSignature, dynamicDataType = "DAVV",
}) {
  return envelope("cryptograms", {
    agent,
    mandates,
    transaction,
    dynamic_data_type: dynamicDataType,
    ...(encryptedInstruction === undefined ? {} : { encrypted_instruction: encryptedInstruction }),
    ...(agentSignature === undefined ? {} : { agent_signature: agentSignature }),
  });
}

export function europeConfirmation({ agent, entries, instructionCompleted = false, agentSignature }) {
  return envelope("confirmations", {
    agent,
    confirmation_data: entries,
    instruction_completed: instructionCompleted,
    ...(agentSignature === undefined ? {} : { agent_signature: agentSignature }),
  });
}

export function europeCancel({ agent, assuranceData, agentSignature }) {
  return envelope("intents", {
    agent,
    ...(assuranceData === undefined ? {} : { assurance_data: assuranceData }),
    ...(agentSignature === undefined ? {} : { agent_signature: agentSignature }),
  });
}
