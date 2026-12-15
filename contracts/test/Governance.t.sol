// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {CuratorController} from "../src/CuratorController.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {MockOnchainActionManager} from "./mocks/MockOnchainActionManager.sol";

/// @notice End to end through the real deploy wiring: the Safe can only act on the
/// controller by scheduling through the timelock and waiting out the delay.
contract GovernanceTest is Test {
    MockOnchainActionManager am;
    Deploy.Deployed d;

    address safe = makeAddr("safe");
    address guardian = makeAddr("guardian");
    address operator = makeAddr("operator");
    address reporter = makeAddr("reporter");
    address keeper = makeAddr("keeper");
    uint256 constant SUB = 123_001;

    function setUp() public {
        vm.warp(1_800_000_000);
        am = new MockOnchainActionManager();
        d = new Deploy()
            .deploy(
                Deploy.Config({
                safe: safe,
                guardian: guardian,
                operator: operator,
                reporter: reporter,
                actionManager: address(am),
                delay: 48 hours
            })
            );
    }

    function viaTimelock(bytes memory call, bytes32 salt) internal {
        TimelockController tl = d.timelock;
        vm.prank(safe);
        tl.schedule(address(d.controller), 0, call, bytes32(0), salt, 48 hours);

        vm.prank(safe);
        vm.expectRevert();
        tl.execute(address(d.controller), 0, call, bytes32(0), salt);

        vm.warp(block.timestamp + 48 hours);
        vm.prank(safe);
        tl.execute(address(d.controller), 0, call, bytes32(0), salt);
    }

    function test_safeCannotCallControllerDirectly() public {
        vm.prank(safe);
        vm.expectRevert();
        d.controller.setSubaccount(SUB, true);
    }

    function test_strangerCannotSchedule() public {
        bytes memory call = abi.encodeCall(CuratorController.setSubaccount, (SUB, true));
        vm.prank(guardian);
        vm.expectRevert();
        d.timelock.schedule(address(d.controller), 0, call, bytes32(0), bytes32(0), 48 hours);
    }

    function test_shortDelayRejected() public {
        bytes memory call = abi.encodeCall(CuratorController.setSubaccount, (SUB, true));
        vm.prank(safe);
        vm.expectRevert();
        d.timelock.schedule(address(d.controller), 0, call, bytes32(0), bytes32(0), 1 hours);
    }

    function test_launchFlowThroughTimelock() public {
        viaTimelock(abi.encodeCall(CuratorController.setSubaccount, (SUB, true)), "register");
        assertTrue(d.controller.isRegistered(SUB));

        uint256[] memory scopes = new uint256[](2);
        (scopes[0], scopes[1]) = (6, 10);
        uint256[] memory subs = new uint256[](1);
        subs[0] = SUB;
        // expiry is checked at execution time, so set it relative to the end of the delay
        uint64 expiry = uint64(block.timestamp + 48 hours + 6 days);
        viaTimelock(abi.encodeCall(CuratorController.authorizeKeeper, (keeper, expiry, scopes, subs)), "keeper");

        MockOnchainActionManager.Submitted memory s = am.lastSubmitted();
        assertEq(s.sender, address(d.controller));
        assertEq(s.data, abi.encode(keeper, uint256(expiry), scopes, subs));

        // guardian acts instantly, no timelock
        vm.prank(guardian);
        d.controller.emergencyRevoke(keeper);
        assertTrue(d.controller.paused());
    }

    function test_timelockHasNoAdminBackdoor() public view {
        assertFalse(d.timelock.hasRole(d.timelock.DEFAULT_ADMIN_ROLE(), safe));
        assertFalse(d.timelock.hasRole(d.timelock.DEFAULT_ADMIN_ROLE(), address(this)));
        assertTrue(d.timelock.hasRole(d.timelock.DEFAULT_ADMIN_ROLE(), address(d.timelock)));
    }
}
