// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {CuratorController} from "../src/CuratorController.sol";
import {StrategyRegistry} from "../src/StrategyRegistry.sol";
import {DecisionLog} from "../src/DecisionLog.sol";
import {IOnchainActionManager} from "../src/interfaces/IOnchainActionManager.sol";

/// @notice Deploys the timelock and the three contracts, wired as in the plan:
///   Safe --proposes/executes--> TimelockController --GOVERNOR_ROLE--> controller, registry, log admin
///   Guardian (watchdog key) --GUARDIAN_ROLE--> instant revoke, pause, halt
///   Operator (keeper ops key) --OPERATOR_ROLE--> renew the keeper key with approved scopes
///   Reporter (keeper L1 hot key) --REPORTER_ROLE--> daily decision-log roots
///
/// The timelock has no admin: after deployment only the Safe, through the delay, can
/// change anything, including the delay itself.
///
/// Env (no keys in the repo; pass the deployer with --account or --ledger):
///   SAFE, GUARDIAN, OPERATOR, REPORTER   required
///   ACTION_MANAGER   default: Derive testnet 0xd3625eCf97E5554C62A48Ac1c9284C9dCeFceB68
///   TIMELOCK_DELAY   seconds, default 172800 (48h)
///
///   forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --account deployer --broadcast
contract Deploy is Script {
    address constant TESTNET_ACTION_MANAGER = 0xd3625eCf97E5554C62A48Ac1c9284C9dCeFceB68;
    uint256 constant DEFAULT_DELAY = 48 hours;

    struct Config {
        address safe;
        address guardian;
        address operator;
        address reporter;
        address actionManager;
        uint256 delay;
    }

    struct Deployed {
        TimelockController timelock;
        CuratorController controller;
        StrategyRegistry registry;
        DecisionLog log;
    }

    function run() external returns (Deployed memory d) {
        Config memory c = Config({
            safe: vm.envAddress("SAFE"),
            guardian: vm.envAddress("GUARDIAN"),
            operator: vm.envAddress("OPERATOR"),
            reporter: vm.envAddress("REPORTER"),
            actionManager: vm.envOr("ACTION_MANAGER", TESTNET_ACTION_MANAGER),
            delay: vm.envOr("TIMELOCK_DELAY", DEFAULT_DELAY)
        });
        vm.startBroadcast();
        d = deploy(c);
        vm.stopBroadcast();

        console.log("TimelockController", address(d.timelock));
        console.log("CuratorController ", address(d.controller));
        console.log("StrategyRegistry  ", address(d.registry));
        console.log("DecisionLog       ", address(d.log));
    }

    function deploy(Config memory c) public returns (Deployed memory d) {
        require(c.safe != address(0) && c.guardian != address(0), "safe and guardian required");
        require(c.guardian != c.safe, "guardian must be a separate key");
        require(c.actionManager.code.length > 0 || block.chainid == 31337, "action manager has no code");

        address[] memory safeOnly = new address[](1);
        safeOnly[0] = c.safe;
        d.timelock = new TimelockController(c.delay, safeOnly, safeOnly, address(0));

        address governor = address(d.timelock);
        d.controller = new CuratorController(IOnchainActionManager(c.actionManager), governor, c.guardian, c.operator);
        d.registry = new StrategyRegistry(governor, c.guardian);
        d.log = new DecisionLog(governor, c.reporter);
    }
}
