// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CuratorController} from "../src/CuratorController.sol";
import {MockOnchainActionManager, MockERC20} from "./mocks/MockOnchainActionManager.sol";

contract CuratorControllerTest is Test {
    MockOnchainActionManager am;
    CuratorController ctl;
    MockERC20 usdc;

    address governor = makeAddr("governor");
    address guardian = makeAddr("guardian");
    address operator = makeAddr("operator");
    address keeper = makeAddr("keeper");
    address stranger = makeAddr("stranger");
    address deriveUsdc = 0x57B03E14d409ADC7fAb6CFc44b5886CAD2D5f02b;

    uint256 constant PERPS = 123_001;
    uint256 constant OPTIONS = 123_002;

    function setUp() public {
        vm.warp(1_800_000_000);
        am = new MockOnchainActionManager();
        ctl = new CuratorController(am, governor, guardian, operator);
        usdc = new MockERC20();
        am.setUnderlying(deriveUsdc, usdc);
        vm.startPrank(governor);
        ctl.setSubaccount(PERPS, true);
        ctl.setSubaccount(OPTIONS, true);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- helpers

    function keeperScopes() internal pure returns (uint256[] memory s) {
        s = new uint256[](4);
        (s[0], s[1], s[2], s[3]) = (5, 6, 10, 19);
    }

    function one(uint256 x) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = x;
    }

    function both() internal pure returns (uint256[] memory a) {
        a = new uint256[](2);
        (a[0], a[1]) = (PERPS, OPTIONS);
    }

    function authorize(uint64 expiry) internal {
        vm.prank(governor);
        ctl.authorizeKeeper(keeper, expiry, keeperScopes(), both());
    }

    // ------------------------------------------------------ SET_SESSION_KEY bytes

    function test_authorizeKeeper_encodesExactly() public {
        uint64 expiry = uint64(block.timestamp + 7 days);
        authorize(expiry);

        MockOnchainActionManager.Submitted memory s = am.lastSubmitted();
        assertEq(s.sender, address(ctl), "owner contract calls the action manager");
        assertEq(s.actionType, 51);
        assertEq(s.data, abi.encode(keeper, uint256(expiry), keeperScopes(), both()));

        (address k, uint256 e, uint256[] memory scopes, uint256[] memory subs) =
            abi.decode(s.data, (address, uint256, uint256[], uint256[]));
        assertEq(k, keeper);
        assertEq(e, expiry);
        assertEq(scopes, keeperScopes());
        assertEq(subs, both());
    }

    function test_revoke_encodesExpiryZero() public {
        authorize(uint64(block.timestamp + 1 days));
        vm.prank(guardian);
        ctl.revokeKey(keeper);

        MockOnchainActionManager.Submitted memory s = am.lastSubmitted();
        assertEq(s.actionType, 51);
        assertEq(s.data, abi.encode(keeper, uint256(0), new uint256[](0), new uint256[](0)));
        (CuratorController.KeyKind kind,,,) = ctl.grantOf(keeper);
        assertEq(uint8(kind), uint8(CuratorController.KeyKind.None));
    }

    // ----------------------------------------------------------- scope guards

    function test_keeper_rejectsForbiddenScopes() public {
        uint256[10] memory bad = [uint256(0), 1, 2, 3, 11, 12, 13, 14, 15, 18];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(governor);
            vm.expectRevert(abi.encodeWithSelector(CuratorController.ScopeNotAllowed.selector, bad[i]));
            ctl.authorizeKeeper(keeper, uint64(block.timestamp + 1 days), one(bad[i]), both());
        }
    }

    function testFuzz_keeper_onlyAllowsTradingScopes(uint256 scope) public {
        vm.assume(scope != 5 && scope != 6 && scope != 10 && scope != 19);
        uint256[] memory scopes = keeperScopes();
        scopes[2] = scope; // one bad scope among good ones
        vm.prank(governor);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.ScopeNotAllowed.selector, scope));
        ctl.authorizeKeeper(keeper, uint64(block.timestamp + 1 days), scopes, both());
    }

    function test_keeper_rejectsEmptyScopes() public {
        vm.prank(governor);
        vm.expectRevert(CuratorController.EmptyScopes.selector);
        ctl.authorizeKeeper(keeper, uint64(block.timestamp + 1 days), new uint256[](0), both());
    }

    function test_temporaryKey_allowsWithdrawAndVaultCreate() public {
        uint256[] memory scopes = new uint256[](2);
        (scopes[0], scopes[1]) = (1, 18);
        vm.prank(governor);
        ctl.authorizeTemporaryKey(stranger, uint64(block.timestamp + 1 days), scopes, one(PERPS));
        assertEq(am.lastSubmitted().data, abi.encode(stranger, block.timestamp + 1 days, scopes, one(PERPS)));
    }

    function test_temporaryKey_rejectsAdminTransferAndKeyScopes() public {
        uint256[5] memory bad = [uint256(0), 11, 14, 15, 23];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(governor);
            vm.expectRevert(abi.encodeWithSelector(CuratorController.ScopeNotAllowed.selector, bad[i]));
            ctl.authorizeTemporaryKey(stranger, uint64(block.timestamp + 1 hours), one(bad[i]), one(PERPS));
        }
    }

    function test_temporaryKey_maxOneDay() public {
        uint64 tooLong = uint64(block.timestamp + 1 days + 1);
        vm.prank(governor);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.BadExpiry.selector, tooLong, block.timestamp + 1 days));
        ctl.authorizeTemporaryKey(stranger, tooLong, one(1), one(PERPS));
    }

    // ------------------------------------------------------ subaccount guards

    function test_rejectsUnregisteredSubaccount() public {
        uint256[] memory subs = both();
        subs[1] = 999;
        vm.prank(governor);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.SubaccountNotRegistered.selector, 999));
        ctl.authorizeKeeper(keeper, uint64(block.timestamp + 1 days), keeperScopes(), subs);
    }

    function test_rejectsEmptySubaccounts_whichDeriveReadsAsAll() public {
        vm.prank(governor);
        vm.expectRevert(CuratorController.EmptySubaccounts.selector);
        ctl.authorizeKeeper(keeper, uint64(block.timestamp + 1 days), keeperScopes(), new uint256[](0));
    }

    // ---------------------------------------------------------- expiry guards

    function test_rejectsExpiryBeyondSevenDays() public {
        uint64 tooLong = uint64(block.timestamp + 7 days + 1);
        vm.prank(governor);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.BadExpiry.selector, tooLong, block.timestamp + 7 days));
        ctl.authorizeKeeper(keeper, tooLong, keeperScopes(), both());
    }

    function test_rejectsExpiryInPastOrZero() public {
        vm.startPrank(governor);
        vm.expectRevert();
        ctl.authorizeKeeper(keeper, 0, keeperScopes(), both());
        vm.expectRevert();
        ctl.authorizeKeeper(keeper, uint64(block.timestamp), keeperScopes(), both());
        vm.stopPrank();
    }

    // ----------------------------------------------------------------- renew

    function test_renew_resubmitsApprovedGrant() public {
        authorize(uint64(block.timestamp + 7 days));
        vm.warp(block.timestamp + 6 days);
        uint64 next = uint64(block.timestamp + 7 days);
        vm.prank(operator);
        ctl.renewKeeper(keeper, next);
        assertEq(am.lastSubmitted().data, abi.encode(keeper, uint256(next), keeperScopes(), both()));
    }

    function test_renew_failsForUnknownOrTemporaryKey() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.NotAKeeperKey.selector, keeper));
        ctl.renewKeeper(keeper, uint64(block.timestamp + 1 days));

        vm.prank(governor);
        ctl.authorizeTemporaryKey(stranger, uint64(block.timestamp + 1 hours), one(1), one(PERPS));
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.NotAKeeperKey.selector, stranger));
        ctl.renewKeeper(stranger, uint64(block.timestamp + 1 days));
    }

    function test_renew_failsAfterSubaccountDeregistered() public {
        authorize(uint64(block.timestamp + 1 days));
        vm.prank(governor);
        ctl.setSubaccount(OPTIONS, false);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.SubaccountNotRegistered.selector, OPTIONS));
        ctl.renewKeeper(keeper, uint64(block.timestamp + 2 days));
    }

    function test_renew_failsAfterRevoke() public {
        authorize(uint64(block.timestamp + 1 days));
        vm.prank(guardian);
        ctl.revokeKey(keeper);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(CuratorController.NotAKeeperKey.selector, keeper));
        ctl.renewKeeper(keeper, uint64(block.timestamp + 1 days));
    }

    // ------------------------------------------------------------- emergency

    function test_emergencyRevoke_revokesAndPauses() public {
        authorize(uint64(block.timestamp + 7 days));
        vm.prank(guardian);
        ctl.emergencyRevoke(keeper);
        assertTrue(ctl.paused());
        assertEq(am.lastSubmitted().data, abi.encode(keeper, uint256(0), new uint256[](0), new uint256[](0)));

        // nothing new while paused
        vm.prank(operator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        ctl.renewKeeper(keeper, uint64(block.timestamp + 1 days));
        vm.prank(governor);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        ctl.authorizeKeeper(keeper, uint64(block.timestamp + 1 days), keeperScopes(), both());

        // a second revoke still works while paused
        vm.prank(guardian);
        ctl.emergencyRevoke(stranger);

        // only the governor unpauses
        bytes32 governorRole = ctl.GOVERNOR_ROLE();
        vm.prank(guardian);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, guardian, governorRole)
        );
        ctl.unpause();
        vm.prank(governor);
        ctl.unpause();
        authorize(uint64(block.timestamp + 1 days));
    }

    // --------------------------------------------------------------- access

    function test_onlyGovernorAuthorizes() public {
        address[3] memory others = [guardian, operator, stranger];
        bytes32 governorRole = ctl.GOVERNOR_ROLE();
        for (uint256 i; i < others.length; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(
                abi.encodeWithSelector(
                    IAccessControl.AccessControlUnauthorizedAccount.selector, others[i], governorRole
                )
            );
            ctl.authorizeKeeper(keeper, uint64(block.timestamp + 1 days), keeperScopes(), both());
        }
    }

    function test_onlyOperatorRenews() public {
        authorize(uint64(block.timestamp + 1 days));
        bytes32 operatorRole = ctl.OPERATOR_ROLE();
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, operatorRole)
        );
        ctl.renewKeeper(keeper, uint64(block.timestamp + 1 days));
    }

    function test_strangerCannotRevokeOrPause() public {
        vm.startPrank(stranger);
        vm.expectRevert();
        ctl.revokeKey(keeper);
        vm.expectRevert();
        ctl.emergencyRevoke(keeper);
        vm.expectRevert();
        ctl.pause();
        vm.stopPrank();
    }

    function test_keeperKeyHoldsNoRoleHere() public view {
        // the session key trades on Derive; it has no power over this contract
        assertFalse(ctl.hasRole(ctl.GOVERNOR_ROLE(), keeper));
        assertFalse(ctl.hasRole(ctl.OPERATOR_ROLE(), keeper));
        assertFalse(ctl.hasRole(ctl.GUARDIAN_ROLE(), keeper));
    }

    // -------------------------------------------------------- funding and sweep

    function test_fundNewAccount_ownedByController() public {
        usdc.mint(address(ctl), 5_000e6);
        vm.prank(governor);
        ctl.fundNewAccount(usdc, deriveUsdc, 5_000e6, 5);

        MockOnchainActionManager.Deposit memory d = am.lastDeposit();
        assertEq(d.sender, address(ctl));
        assertEq(d.asset, deriveUsdc);
        assertEq(d.amount, 5_000e6);
        assertEq(d.managerId, 5);
        assertEq(d.owner, address(ctl), "subaccount owner must be the controller");
        assertEq(usdc.balanceOf(address(am)), 5_000e6);
        assertEq(usdc.allowance(address(ctl), address(am)), 0, "no standing allowance");
    }

    function test_sweep_onlyGovernor() public {
        usdc.mint(address(ctl), 100e6);
        vm.prank(stranger);
        vm.expectRevert();
        ctl.sweep(IERC20(address(usdc)), stranger, 100e6);

        vm.prank(governor);
        ctl.sweep(IERC20(address(usdc)), governor, 100e6);
        assertEq(usdc.balanceOf(governor), 100e6);
    }
}
