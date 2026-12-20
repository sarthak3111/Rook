import { getPublicDemoRuntimeMeta } from "../stellar/agent-custody.js";
import { inspectSmartAccountAgentPolicy } from "../stellar/policy-inspector.js";

async function main() {
  console.log("[ROOK M3 setup] Bootstrapping protected M2 demo Smart Account on Stellar Testnet...");
  const meta = await getPublicDemoRuntimeMeta({ caller: "controlled_setup" });
  const state = await inspectSmartAccountAgentPolicy(meta.smartAccountAddress, {
    agentSignerPublicKey: meta.agentSignerPublicKey,
  });

  console.log(
    JSON.stringify(
      {
        smartAccountAddress: state.smartAccountAddress,
        ruleId: state.ruleId,
        policyType: state.policyType,
        capabilities: state.capabilities,
        maxPerTxXlm: state.maxPerTxXlm,
        dailyBudgetXlm: state.dailyBudgetXlm,
        paused: state.paused,
        allowedRecipientsCount: state.allowedRecipients.length,
        agentSignerPublicKey: state.agentSignerPublicKey,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
