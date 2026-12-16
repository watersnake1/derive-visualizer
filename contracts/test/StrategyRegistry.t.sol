// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StrategyRegistry} from "../src/StrategyRegistry.sol";

contract StrategyRegistryTest is Test {
    StrategyRegistry reg;
    address governor = makeAddr("governor");
    address guardian = makeAddr("guardian");
    bytes32 constant PERPS = keccak256("BULL_PERPS");
    bytes32 constant HASH = keccak256("config-v1");

    function setUp() public {
        reg = new StrategyRegistry(governor, guardian);
    }

    function perpsParams() internal pure returns (StrategyRegistry.Params memory p) {
        string[] memory assets = new string[](2);
        (assets[0], assets[1]) = ("BTC", "ETH");
        p = StrategyRegistry.Params({
            subaccountId: 123_001,
            managerId: 5,
            depositAsset: 0x57B03E14d409ADC7fAb6CFc44b5886CAD2D5f02b,
            strategy: 1,
            maxExposureBps: 15_000,
            maxPremiumBps: 0,
            paramsHash: HASH,
            paramsUri: "ipfs://config-v1",
            assets: assets
        });
    }

    function test_setParams_storesAndVersions() public {
        vm.prank(governor);
        reg.setParams(PERPS, perpsParams());
        (bytes32 h, uint32 version,, bool halted) = reg.status(PERPS);
        assertEq(h, HASH);
        assertEq(version, 1);
        assertFalse(halted);
        assertEq(reg.params(PERPS).assets[1], "ETH");
        assertEq(reg.vaultCount(), 1);

        StrategyRegistry.Params memory p = perpsParams();
        p.paramsHash = keccak256("config-v2");
        vm.prank(governor);
        reg.setParams(PERPS, p);
        (, version,,) = reg.status(PERPS);
        assertEq(version, 2);
        assertEq(reg.vaultCount(), 1);
    }

    function test_canTrade_needsMatchingHashAndNotHalted() public {
        assertFalse(reg.canTrade(PERPS, HASH), "unknown vault");
        vm.prank(governor);
        reg.setParams(PERPS, perpsParams());
        assertTrue(reg.canTrade(PERPS, HASH));
        assertFalse(reg.canTrade(PERPS, keccak256("drifted")));

        vm.prank(guardian);
        reg.halt(PERPS);
        assertFalse(reg.canTrade(PERPS, HASH));

        vm.prank(guardian);
        vm.expectRevert();
        reg.resume(PERPS);
        vm.prank(governor);
        reg.resume(PERPS);
        assertTrue(reg.canTrade(PERPS, HASH));
    }

    function test_onlyGovernorSets() public {
        StrategyRegistry.Params memory p = perpsParams();
        vm.prank(guardian);
        vm.expectRevert();
        reg.setParams(PERPS, p);
    }

    function optionsParams() internal pure returns (StrategyRegistry.Params memory p) {
        p = perpsParams();
        p.subaccountId = 123_002;
        p.strategy = 2;
        p.maxExposureBps = 20_000;
        p.maxPremiumBps = 4000;
    }

    function test_acceptsAllFourStrategies() public {
        StrategyRegistry.Params memory bearPerps = perpsParams();
        bearPerps.strategy = 3;
        StrategyRegistry.Params memory puts = optionsParams();
        puts.strategy = 4;
        vm.startPrank(governor);
        reg.setParams(PERPS, perpsParams());
        reg.setParams(keccak256("BULL_OPTIONS"), optionsParams());
        reg.setParams(keccak256("BEAR_PERPS"), bearPerps);
        reg.setParams(keccak256("BEAR_OPTIONS"), puts);
        vm.stopPrank();
        assertEq(reg.params(keccak256("BEAR_PERPS")).strategy, reg.STRATEGY_PERPS_SHORT());
        assertEq(reg.params(keccak256("BEAR_OPTIONS")).strategy, reg.STRATEGY_PUTS());
        assertEq(reg.params(PERPS).strategy, reg.STRATEGY_PERPS());
        assertEq(reg.params(keccak256("BULL_OPTIONS")).strategy, reg.STRATEGY_OPTIONS());
        assertEq(reg.params(keccak256("BULL_OPTIONS")).maxPremiumBps, 4000);
        assertEq(reg.vaultCount(), 4);
    }

    function test_rejectsOutOfBoundsParams() public {
        StrategyRegistry.Params memory p;

        p = perpsParams();
        p.strategy = 0;
        expectInvalid(p, "strategy");

        p = perpsParams();
        p.strategy = 5;
        expectInvalid(p, "strategy");

        p = perpsParams();
        p.strategy = 3; // short perps pay no premium either
        p.maxPremiumBps = 100;
        expectInvalid(p, "maxPremiumBps");

        p = optionsParams();
        p.strategy = 4; // puts need a premium limit
        p.maxPremiumBps = 0;
        expectInvalid(p, "maxPremiumBps");

        p = perpsParams();
        p.maxExposureBps = 0;
        expectInvalid(p, "maxExposureBps");

        p = perpsParams();
        p.maxExposureBps = 20_001;
        expectInvalid(p, "maxExposureBps");

        p = perpsParams();
        p.maxPremiumBps = 100; // perps pay no premium
        expectInvalid(p, "maxPremiumBps");

        p = optionsParams();
        p.maxPremiumBps = 0;
        expectInvalid(p, "maxPremiumBps");

        p = optionsParams();
        p.maxPremiumBps = 5001;
        expectInvalid(p, "maxPremiumBps");

        p = perpsParams();
        p.paramsHash = bytes32(0);
        expectInvalid(p, "paramsHash");

        p = perpsParams();
        p.assets = new string[](0);
        expectInvalid(p, "assets");

        p = perpsParams();
        p.subaccountId = 0;
        expectInvalid(p, "subaccountId");
    }

    function test_haltUnknownVaultReverts() public {
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(StrategyRegistry.UnknownVault.selector, PERPS));
        reg.halt(PERPS);
    }

    function expectInvalid(StrategyRegistry.Params memory p, string memory reason) internal {
        vm.prank(governor);
        vm.expectRevert(abi.encodeWithSelector(StrategyRegistry.InvalidParams.selector, reason));
        reg.setParams(PERPS, p);
    }
}
