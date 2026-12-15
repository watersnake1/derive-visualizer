// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IOnchainActionManager} from "../../src/interfaces/IOnchainActionManager.sol";

/// @notice Records every call so tests can assert the exact bytes sent to Derive.
contract MockOnchainActionManager is IOnchainActionManager {
    struct Submitted {
        address sender;
        uint256 actionType;
        bytes data;
    }

    struct Deposit {
        address sender;
        address asset;
        uint256 amount;
        uint32 managerId;
        address owner;
    }

    /// @dev Derive asset address => L1 token it pulls.
    mapping(address => IERC20) public underlying;
    Submitted[] public submitted;
    Deposit[] public deposits;

    function setUnderlying(address asset, IERC20 token) external {
        underlying[asset] = token;
    }

    function submit(uint256 actionType, bytes calldata data) external payable returns (uint256) {
        submitted.push(Submitted(msg.sender, actionType, data));
        return submitted.length;
    }

    function depositToNewSubaccount(address asset, uint256 amount, uint32 managerId, address owner)
        external
        returns (uint256)
    {
        underlying[asset].transferFrom(msg.sender, address(this), amount);
        deposits.push(Deposit(msg.sender, asset, amount, managerId, owner));
        return 1000 + deposits.length;
    }

    function submittedCount() external view returns (uint256) {
        return submitted.length;
    }

    function lastSubmitted() external view returns (Submitted memory) {
        return submitted[submitted.length - 1];
    }

    function lastDeposit() external view returns (Deposit memory) {
        return deposits[deposits.length - 1];
    }
}

contract MockERC20 is ERC20 {
    constructor() ERC20("Mock USDC", "mUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
