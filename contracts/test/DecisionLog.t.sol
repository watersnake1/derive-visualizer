// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {DecisionLog} from "../src/DecisionLog.sol";

contract DecisionLogTest is Test {
    DecisionLog dlog;
    address admin = makeAddr("admin");
    address reporter = makeAddr("reporter");
    bytes32 constant PRIME = keccak256("PRIME");
    uint64 today;

    bytes recA = bytes('{"sleeve":"calendar","asset":"BTC","action":"open"}');
    bytes recB = bytes('{"sleeve":"sellVol","asset":"ETH","action":"skip","reason":"spread"}');

    function setUp() public {
        vm.warp(1_800_000_000);
        dlog = new DecisionLog(admin, reporter);
        today = uint64(block.timestamp / 1 days);
    }

    function leaf(bytes memory rec) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(rec)));
    }

    function root2(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    function test_postAndVerify() public {
        bytes32 a = leaf(recA);
        bytes32 b = leaf(recB);
        vm.prank(reporter);
        dlog.postBatch(PRIME, today, root2(a, b), "ipfs://day");

        bytes32[] memory proofA = new bytes32[](1);
        proofA[0] = b;
        assertTrue(dlog.verify(PRIME, today, recA, proofA));

        bytes32[] memory proofB = new bytes32[](1);
        proofB[0] = a;
        assertTrue(dlog.verify(PRIME, today, recB, proofB));

        assertFalse(dlog.verify(PRIME, today, bytes('{"forged":true}'), proofA));
        assertFalse(dlog.verify(PRIME, today - 1, recA, proofA), "no batch that day");
    }

    /// Vector produced by keeper/src/merkle.ts: the keeper's roots and proofs must verify here.
    function test_keeperMerkleVector() public {
        bytes32 root = 0x42be9afd900c455f02f79aa862299c7d30c8367727feca9df746a2e60244334d;
        vm.prank(reporter);
        dlog.postBatch(PRIME, today, root, "keeper");

        bytes32[] memory p0 = new bytes32[](2);
        p0[0] = 0x246e05ba2f33edbb75cb43e4edf9d90d89368ff12e63dfe0dd32269b06d2e000;
        p0[1] = 0xb87f9052dd54eb9a72a00ed48fad38629fdeaca83d0e866bb4921c4f4eca32b4;
        assertTrue(dlog.verify(PRIME, today, bytes('{"kind":"open","id":"a"}'), p0));

        bytes32[] memory p2 = new bytes32[](1);
        p2[0] = 0x24ac625bb7499111ad7211ec23743e914269c8a34eca4243c5ee1ba5354066ea;
        assertTrue(dlog.verify(PRIME, today, bytes('{"kind":"close","id":"c"}'), p2));
        assertFalse(dlog.verify(PRIME, today, bytes('{"kind":"close","id":"x"}'), p2));
    }

    function test_writeOnce() public {
        vm.startPrank(reporter);
        dlog.postBatch(PRIME, today, keccak256("r1"), "u1");
        vm.expectRevert(abi.encodeWithSelector(DecisionLog.AlreadyPosted.selector, PRIME, today));
        dlog.postBatch(PRIME, today, keccak256("r2"), "u2");
        vm.stopPrank();
        assertEq(dlog.batch(PRIME, today).root, keccak256("r1"));
    }

    function test_rejectsFutureDayAndEmptyRoot() public {
        vm.startPrank(reporter);
        vm.expectRevert(abi.encodeWithSelector(DecisionLog.FutureDay.selector, today + 1));
        dlog.postBatch(PRIME, today + 1, keccak256("r"), "u");
        vm.expectRevert(DecisionLog.EmptyRoot.selector);
        dlog.postBatch(PRIME, today, bytes32(0), "u");
        vm.stopPrank();
    }

    function test_onlyReporter() public {
        vm.prank(admin);
        vm.expectRevert();
        dlog.postBatch(PRIME, today, keccak256("r"), "u");
    }
}
