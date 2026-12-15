// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @title DecisionLog
/// @notice One Merkle root per vault per day over everything the keeper decided:
/// signals, proposals, the checks each passed or failed, and the orders sent. The
/// full records live at `uri`. Roots are write-once, so a day's log cannot be
/// rewritten after the trades are known, and anyone can prove a given record
/// was committed.
///
/// Leaves are keccak256(bytes.concat(keccak256(record))), the OpenZeppelin
/// StandardMerkleTree convention, so off-chain proofs come from the OZ merkle-tree package.
contract DecisionLog is AccessControl {
    bytes32 public constant REPORTER_ROLE = keccak256("REPORTER_ROLE");

    struct Batch {
        bytes32 root;
        uint64 postedAt;
        string uri;
    }

    mapping(bytes32 vaultKey => mapping(uint64 day => Batch)) internal _batches;

    event BatchPosted(bytes32 indexed vaultKey, uint64 indexed day, bytes32 root, string uri);

    error AlreadyPosted(bytes32 vaultKey, uint64 day);
    error FutureDay(uint64 day);
    error EmptyRoot();

    constructor(address admin, address reporter) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(REPORTER_ROLE, reporter);
    }

    /// @param day days since the Unix epoch (UTC), i.e. floor(timestamp / 86400)
    function postBatch(bytes32 vaultKey, uint64 day, bytes32 root, string calldata uri)
        external
        onlyRole(REPORTER_ROLE)
    {
        if (root == bytes32(0)) revert EmptyRoot();
        // forge-lint: disable-next-line(block-timestamp)
        if (day > block.timestamp / 1 days) revert FutureDay(day);
        Batch storage b = _batches[vaultKey][day];
        if (b.root != bytes32(0)) revert AlreadyPosted(vaultKey, day);
        b.root = root;
        b.postedAt = uint64(block.timestamp);
        b.uri = uri;
        emit BatchPosted(vaultKey, day, root, uri);
    }

    function batch(bytes32 vaultKey, uint64 day) external view returns (Batch memory) {
        return _batches[vaultKey][day];
    }

    /// @notice True if `record` (the raw leaf bytes) is in that day's committed batch.
    function verify(bytes32 vaultKey, uint64 day, bytes calldata record, bytes32[] calldata proof)
        external
        view
        returns (bool)
    {
        bytes32 root = _batches[vaultKey][day].root;
        if (root == bytes32(0)) return false;
        bytes32 leaf = keccak256(bytes.concat(keccak256(record)));
        return MerkleProof.verify(proof, root, leaf);
    }
}
