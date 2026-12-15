// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StrategyRegistry} from "../src/StrategyRegistry.sol";

contract StrategyRegistryTest is Test {
    StrategyRegistry reg;
    address governor = makeAddr("governor");
    address guardian = makeAddr("guardian");
    bytes32 constant PRIME = keccak256("PRIME");
    bytes32 constant HASH = keccak256("config-v1");

    function setUp() public {
        reg = new StrategyRegistry(governor, guardian);
    }

    function primeParams() internal pure returns (StrategyRegistry.Params memory p) {
        string[] memory assets = new string[](2);
        (assets[0], assets[1]) = ("BTC", "ETH");
        p = StrategyRegistry.Params({
            subaccountId: 123_001,
            managerId: 5,
            depositAsset: 0x57B03E14d409ADC7fAb6CFc44b5886CAD2D5f02b,
            enabledSleeves: 0x1f,
            riskBps: 200,
            premiumBps: 75,
            maxOpenRiskBps: 1000,
            maxBucketShareBps: 6000,
            liquidityBufferBps: 2000,
            paramsHash: HASH,
            paramsUri: "ipfs://config-v1",
            assets: assets
        });
    }

    function test_setParams_storesAndVersions() public {
        vm.prank(governor);
        reg.setParams(PRIME, primeParams());
        (bytes32 h, uint32 version,, bool halted) = reg.status(PRIME);
        assertEq(h, HASH);
        assertEq(version, 1);
        assertFalse(halted);
        assertEq(reg.params(PRIME).assets[1], "ETH");
        assertEq(reg.vaultCount(), 1);

        StrategyRegistry.Params memory p = primeParams();
        p.paramsHash = keccak256("config-v2");
        vm.prank(governor);
        reg.setParams(PRIME, p);
        (, version,,) = reg.status(PRIME);
        assertEq(version, 2);
        assertEq(reg.vaultCount(), 1);
    }

    function test_canTrade_needsMatchingHashAndNotHalted() public {
        assertFalse(reg.canTrade(PRIME, HASH), "unknown vault");
        vm.prank(governor);
        reg.setParams(PRIME, primeParams());
        assertTrue(reg.canTrade(PRIME, HASH));
        assertFalse(reg.canTrade(PRIME, keccak256("drifted")));

        vm.prank(guardian);
        reg.halt(PRIME);
        assertFalse(reg.canTrade(PRIME, HASH));

        vm.prank(guardian);
        vm.expectRevert();
        reg.resume(PRIME);
        vm.prank(governor);
        reg.resume(PRIME);
        assertTrue(reg.canTrade(PRIME, HASH));
    }

    function test_onlyGovernorSets() public {
        StrategyRegistry.Params memory p = primeParams();
        vm.prank(guardian);
        vm.expectRevert();
        reg.setParams(PRIME, p);
    }

    function test_rejectsOutOfBoundsParams() public {
        StrategyRegistry.Params memory p;

        p = primeParams();
        p.riskBps = 501;
        expectInvalid(p, "riskBps");

        p = primeParams();
        p.premiumBps = 300;
        expectInvalid(p, "premiumBps");

        p = primeParams();
        p.maxOpenRiskBps = 5001;
        expectInvalid(p, "maxOpenRiskBps");

        p = primeParams();
        p.enabledSleeves = 0x20;
        expectInvalid(p, "enabledSleeves");

        p = primeParams();
        p.paramsHash = bytes32(0);
        expectInvalid(p, "paramsHash");

        p = primeParams();
        p.assets = new string[](0);
        expectInvalid(p, "assets");

        p = primeParams();
        p.subaccountId = 0;
        expectInvalid(p, "subaccountId");
    }

    function test_haltUnknownVaultReverts() public {
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(StrategyRegistry.UnknownVault.selector, PRIME));
        reg.halt(PRIME);
    }

    function expectInvalid(StrategyRegistry.Params memory p, string memory reason) internal {
        vm.prank(governor);
        vm.expectRevert(abi.encodeWithSelector(StrategyRegistry.InvalidParams.selector, reason));
        reg.setParams(PRIME, p);
    }
}
